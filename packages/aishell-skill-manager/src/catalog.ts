/**
 * Catalog store: read, validate, refresh, and cache `INSTALLABLE_SKILLS.json`.
 *
 * The file's format is frozen upstream — this module never rewrites fetched
 * bytes (refresh is write-what-you-fetched), and parsing adapts to the file,
 * not the other way around. A network refresh is single-flight, bounded by an
 * explicit download deadline, and atomic on disk (`tmp` + `rename`); a failed
 * or cancelled refresh keeps the previous file and cache.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/catalog
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { CatalogCommand, CatalogEntry, DiagnosticLogger } from './types.ts'

/** Upper bound on one catalog download; the production file is ~2.7 MB. */
const MAX_CATALOG_BYTES = 16 * 1024 * 1024

/** Logger line prefix shared by catalog diagnostics. */
const LOG_PREFIX = 'aishell-skill-manager'

/** Construction options for {@link CatalogStore}. */
export interface CatalogStoreOptions {
  /** Catalog download URL; the production metadata raw file. */
  readonly url: string
  /** Local catalog file path. */
  readonly path: string
  /** Periodic refresh interval in milliseconds; `0` refreshes at startup only. */
  readonly refreshIntervalMs: number
  /** Upper bound on one catalog download's wall-clock duration in milliseconds. */
  readonly downloadTimeoutMs: number
  /** Diagnostic logger. */
  readonly logger: DiagnosticLogger
}

/** Read and refresh one `INSTALLABLE_SKILLS.json` with a validated entry cache. */
export class CatalogStore {
  private readonly options: CatalogStoreOptions
  private cache: readonly CatalogEntry[] | undefined
  private refreshInflight: Promise<readonly CatalogEntry[]> | undefined
  private timer: ReturnType<typeof setInterval> | undefined

  /** @param options - resolved configuration; see {@link CatalogStoreOptions}. */
  constructor(options: CatalogStoreOptions) {
    this.options = options
  }

  /**
   * Read the cached entries, loading the catalog file on first use.
   * @throws when the catalog file exists but is missing, unreadable, or malformed.
   */
  async entries(): Promise<readonly CatalogEntry[]> {
    if (this.cache === undefined) {
      this.cache = await this.loadFromDisk()
    }
    return this.cache
  }

  /**
   * Find one catalog entry by skill name.
   * @param name - exact kebab-case skill name.
   * @returns the entry, or `undefined` when no catalog entry carries the name.
   */
  async find(name: string): Promise<CatalogEntry | undefined> {
    return (await this.entries()).find(entry => entry.name === name)
  }

  /**
   * Refresh the catalog from the network: single-flight download, validation
   * before any disk write, atomic replacement, cache swap. Concurrent callers
   * share one flight, and that flight's cancellation applies to every joined
   * caller.
   * @param signal - aborts the download; a settled write is never rolled back.
   * @returns the freshly loaded entries.
   * @throws when the download exceeds its deadline, is cancelled, or the
   *   validation or write fails; the previous file and cache survive.
   */
  refresh(signal?: AbortSignal): Promise<readonly CatalogEntry[]> {
    this.refreshInflight ??= this.doRefresh(signal).finally(() => {
      this.refreshInflight = undefined
    })
    return this.refreshInflight
  }

  /**
   * Start the startup refresh and the periodic timer.
   * @returns the stop function cancelling the timer; an in-flight refresh still settles.
   */
  start(): () => void {
    const kick = (): void => {
      void this.refresh()
        .catch(error => {
          this.options.logger.warn(
            `${LOG_PREFIX}: catalog refresh failed: %s`,
            error instanceof Error ? error.message : String(error),
          )
        })
    }
    kick()
    if (this.options.refreshIntervalMs > 0) {
      this.timer = setInterval(kick, this.options.refreshIntervalMs)
      this.timer.unref()
    }
    return () => {
      if (this.timer !== undefined) {
        clearInterval(this.timer)
        this.timer = undefined
      }
    }
  }

  /** Download, validate, atomically write, and reload the catalog. */
  private async doRefresh(signal?: AbortSignal): Promise<readonly CatalogEntry[]> {
    const text = await this.download(signal)
    const entries = parseCatalog(text, this.options.logger)
    const tmp = `${this.options.path}.tmp`
    await mkdir(dirname(this.options.path), { recursive: true })
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, this.options.path)
    this.cache = entries
    return entries
  }

  /** Read and parse the local catalog file. */
  private async loadFromDisk(): Promise<readonly CatalogEntry[]> {
    const text = await readFile(this.options.path, 'utf8')
    return parseCatalog(text, this.options.logger)
  }

  /**
   * Download under the caller's cancellation plus the store's deadline, and
   * classify the failure: a caller cancellation crosses as itself, an expired
   * deadline is reported as a deadline failure.
   */
  private async download(signal?: AbortSignal): Promise<string> {
    const deadline = AbortSignal.timeout(this.options.downloadTimeoutMs)
    const combined = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
    try {
      return await this.fetchBody(combined)
    } catch (error) {
      if (signal?.aborted) throw error
      if (deadline.aborted) {
        throw new Error(`catalog download exceeded the ${this.options.downloadTimeoutMs} ms deadline`)
      }
      throw error
    }
  }

  /** Fetch the catalog document with a byte cap; the body is validated by the caller. */
  private async fetchBody(signal: AbortSignal): Promise<string> {
    const response = await fetch(this.options.url, {
      signal,
      redirect: 'follow',
    })
    if (!response.ok) {
      throw new Error(`catalog fetch failed: HTTP ${response.status}`)
    }
    if (response.body === null) {
      throw new Error('catalog fetch returned no body')
    }
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > MAX_CATALOG_BYTES) {
        void reader.cancel().catch(() => undefined)
        throw new Error(`catalog exceeds the ${MAX_CATALOG_BYTES} byte download cap`)
      }
      chunks.push(value)
    }
    const combined = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf8', { fatal: true }).decode(combined)
  }
}

/**
 * Parse and validate one catalog document into entries.
 * @param text - raw catalog file text.
 * @param logger - diagnostics receiver for skipped entries.
 * @returns the valid entries, in file order.
 * @throws when the text is not JSON or the root's `skills` is not an array.
 */
export function parseCatalog(text: string, logger: DiagnosticLogger): readonly CatalogEntry[] {
  const root: unknown = JSON.parse(text)
  if (typeof root !== 'object' || root === null || Array.isArray(root)) {
    throw new Error('catalog root is not an object')
  }
  const skills: unknown = (root as { skills?: unknown }).skills
  if (!Array.isArray(skills)) {
    throw new Error('catalog "skills" is not an array')
  }
  const entries: CatalogEntry[] = []
  for (const raw of skills) {
    const entry = parseEntry(raw)
    if (entry === undefined) {
      continue
    }
    if (!isSkillName(entry.name)) {
      logger.warn(`${LOG_PREFIX}: skipping catalog entry with invalid name %s`, entry.name)
      continue
    }
    entries.push(entry)
  }
  return entries
}

/** Parse one raw catalog entry; `undefined` when the entry has no usable name. */
function parseEntry(raw: unknown): CatalogEntry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const name = record.name
  if (typeof name !== 'string' || name === '') return undefined
  const frontmatter = record.frontmatter
  const skillMd = record.skill_md
  const skillFolderMd5 = record.skill_folder_md5
  const installCmd = parseCommand(record.install_cmd)
  const removeCmd = parseCommand(record.remove_cmd)
  return {
    name,
    ...typeof frontmatter === 'object' && frontmatter !== null
      ? { frontmatter: frontmatter as Readonly<Record<string, unknown>> }
      : {},
    skillMd: typeof skillMd === 'string' ? skillMd : '',
    ...installCmd !== undefined ? { installCmd } : {},
    ...removeCmd !== undefined ? { removeCmd } : {},
    skillFolderMd5: typeof skillFolderMd5 === 'string' ? skillFolderMd5 : '',
  }
}

/** Parse one `{ cmd, args }` command object; `undefined` when malformed. */
function parseCommand(raw: unknown): CatalogCommand | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const cmd = record.cmd
  const args = record.args
  if (typeof cmd !== 'string' || cmd === '' || !Array.isArray(args)) return undefined
  if (!args.every(arg => typeof arg === 'string')) return undefined
  return { cmd, args }
}
