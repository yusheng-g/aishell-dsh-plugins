/**
 * Install engine: execute catalog-supplied install/remove commands under the
 * original security invariants.
 *
 * The catalog is fetched from a remote repository; a MITM or repository
 * compromise could inject an arbitrary program or point the install URL at an
 * attacker host. Both defenses are fixed invariants, deliberately not plugin
 * configuration: the command must be `npx` and URL-like arguments must be
 * `https://` URLs on `gitcode.com` — the sole command, scheme, and origin
 * the shipped catalog uses. Execution goes through the `ctx.subprocess` seam
 * with an explicit argv (never shell-interpreted) over the seam's scrubbed
 * parent environment, plus an explicit npm-config pass-through, under an
 * explicit wall-clock deadline: a caller cancellation propagates as itself
 * while an expired deadline is reported as a deadline failure. A post-run
 * `SKILL.md` check verifies the command actually installed (or removed) the
 * skill it claimed to.
 *
 * Every operation is journaled before its command runs (write-ahead intent
 * markers plus pre-upgrade backups under a sibling of the skills directory),
 * so failure, cancellation, and process crashes share one compensating
 * path: unverified installs sweep their half-written folder and restore the
 * backup, verified installs commit, and interrupted removes keep a
 * still-working skill while sweeping residue. `recover()` replays those
 * decisions at startup, re-reading each marker under the per-name lock so it
 * races safely with user actions. The skills CLI's own lockfile is external
 * state this engine never touches.
 *
 * Installs are two-phase: the skills CLI has a fixed global target
 * (`~/.agents/skills`, not configurable), so the command stages there first
 * and the engine relocates the verified folder into the configured skills
 * directory — rename within one filesystem, copy+delete across. Compensation
 * sweeps both directories, so crash residue never survives in either.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/install
 */

import { access, cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { CatalogCommand, CatalogEntry, DiagnosticLogger } from './types.ts'
import { errorMessage } from './error.ts'
import { folderMd5 } from './md5.ts'

/** Sole executable the engine accepts from catalog commands. */
const ALLOWED_COMMANDS: ReadonlySet<string> = new Set(['npx'])

/** Sole install-URL origin the engine accepts from catalog args. */
const ALLOWED_ORIGINS: ReadonlySet<string> = new Set(['gitcode.com'])

/** Logger line prefix shared by engine diagnostics. */
const LOG_PREFIX = 'aishell-skill-manager'

/** Journal root name; a sibling of the skills directory, outside the watched roots. */
const JOURNAL_DIR_NAME = '.aishell-skill-manager'

/** Termination grace the subprocess seam gets to drain collected pipes. */
const COMMAND_GRACE_MS = 5_000

/** In-memory capture budget for install/remove command output. */
const OUTPUT_MAX_BYTES = 1024 * 1024

/** npm configuration names forwarded to catalog commands. */
const NPM_CONFIG_KEYS: readonly string[] = [
  'NPM_CONFIG_REGISTRY',
  'NPM_CONFIG_PROXY',
  'NPM_CONFIG_HTTPS_PROXY',
]

/**
 * The subprocess capability the engine consumes: spawning one fully specified
 * command. `ctx.subprocess` satisfies it.
 */
export interface SubprocessSpawnCapability {
  /**
   * Start one managed child process from a fully-specified spec.
   * @param spec - argv, directory, stdio dispositions, grace, cancellation, and environment.
   * @returns the live process handle.
   */
  spawn(spec: SubprocessSpawnSpec): SubprocessHandle
}

/** Construction options for {@link SkillInstallEngine}. */
export interface SkillInstallEngineOptions {
  /** Directory catalog skills install into (contains one folder per skill). */
  readonly skillsDir: string
  /** Fixed directory the skills CLI stages into (its global `-g` target). */
  readonly cliSkillsDir: string
  /** Subprocess seam used to execute catalog commands. */
  readonly subprocess: SubprocessSpawnCapability
  /** Per-command wall-clock deadline in milliseconds. */
  readonly commandTimeoutMs: number
  /** Diagnostic logger. */
  readonly logger: DiagnosticLogger
}

/**
 * Outcome of one successful install or remove.
 */
export interface InstallOutcome {
  /** Whether the skill is installed after the command ran. */
  readonly installed: boolean
  /** Installed and differing from the catalog's folder MD5. */
  readonly upgradeable: boolean
}

/**
 * The install-engine capability the skill-panel routes consume: install and
 * remove by catalog entry, cancellable mid-command.
 */
export interface SkillInstaller {
  /**
   * Install one catalog skill.
   * @param entry - catalog entry whose `installCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run.
   * @returns the post-install state, verified on disk.
   */
  install(entry: CatalogEntry, signal?: AbortSignal): Promise<InstallOutcome>
  /**
   * Remove one catalog skill.
   * @param entry - catalog entry whose `removeCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run.
   * @returns the post-remove state, verified on disk.
   */
  remove(entry: CatalogEntry, signal?: AbortSignal): Promise<InstallOutcome>
}

/** One journaled operation intent, written before its command runs. */
interface PendingMarker {
  /** Which engine operation the entry records. */
  readonly op: 'install' | 'remove'
  /** `running` until the outcome is verified on disk, `verified` at the commit point. */
  readonly state: 'running' | 'verified'
  /** ISO timestamp of the attempt, for journal inspection. */
  readonly startedAt: string
}

/**
 * Execute catalog install/remove commands with allowlists, per-name
 * serialization, deadline, post-run verification, and journaled compensation
 * for failed, cancelled, and crash-interrupted operations.
 */
export class SkillInstallEngine implements SkillInstaller {
  private readonly options: SkillInstallEngineOptions
  private readonly locks = new Map<string, Promise<unknown>>()
  private readonly journalRoot: string
  private readonly pendingDir: string
  private readonly backupDir: string

  /** @param options - resolved configuration; see {@link SkillInstallEngineOptions}. */
  constructor(options: SkillInstallEngineOptions) {
    this.options = options
    this.journalRoot = join(dirname(options.skillsDir), JOURNAL_DIR_NAME)
    this.pendingDir = join(this.journalRoot, 'pending')
    this.backupDir = join(this.journalRoot, 'backup')
  }

  /**
   * Install one catalog skill.
   * @param entry - catalog entry whose `installCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run and
   *   propagates as itself, never wrapped as a command failure.
   * @returns the post-install state, verified on disk.
   * @throws when the entry has no install command, the command or its
   *   arguments fail the allowlists, the command fails or exceeds its
   *   deadline, or no `SKILL.md` appears in the CLI staging directory. A
   *   failed or cancelled install is compensated: the half-written folder is
   *   swept from both directories and any pre-upgrade backup restored.
   */
  async install(entry: CatalogEntry, signal?: AbortSignal): Promise<InstallOutcome> {
    return await this.runLocked(entry.name, async () => {
      const command = this.commandFor(entry.installCmd, 'install_cmd', entry.name)
      await this.backupExisting(entry.name)
      await this.writePending(entry.name, 'install', 'running')
      try {
        await this.execute(command, signal)
        if (!(await isSkillInstalled(this.options.cliSkillsDir, entry.name))) {
          throw new Error('install command succeeded but SKILL.md not found')
        }
        await this.relocateSkill(entry.name)
        const upgradeable = await isSkillUpgradeable(this.options.skillsDir, entry.name, entry.skillFolderMd5)
        // The verified marker is the commit point; everything after it is cleanup.
        await this.writePending(entry.name, 'install', 'verified')
        await this.finishCommit(entry.name)
        return { installed: true, upgradeable }
      } catch (error) {
        await this.rollbackInstall(entry.name)
        throw error
      }
    })
  }

  /**
   * Remove one catalog skill.
   * @param entry - catalog entry whose `removeCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run and
   *   propagates as itself, never wrapped as a command failure.
   * @returns the post-remove state, verified on disk.
   * @throws when the entry has no remove command, the command or its
   *   arguments fail the allowlists, the command fails or exceeds its
   *   deadline, or the target folder survives the engine's own sweep. A
   *   skill whose `SKILL.md` survived a failed remove is kept retryable;
   *   residue whose `SKILL.md` is already gone is swept from both directories.
   */
  async remove(entry: CatalogEntry, signal?: AbortSignal): Promise<InstallOutcome> {
    return await this.runLocked(entry.name, async () => {
      const command = this.commandFor(entry.removeCmd, 'remove_cmd', entry.name)
      await this.writePending(entry.name, 'remove', 'running')
      try {
        await this.execute(command, signal)
        await this.sweepTarget(entry.name)
        await this.sweepStaging(entry.name)
        await this.clearPending(entry.name)
        return { installed: false, upgradeable: false }
      } catch (error) {
        await this.rollbackRemove(entry.name)
        throw error
      }
    })
  }

  /** Serialize per-skill work; concurrent calls on one name run in order. */
  private async runLocked<T>(name: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(name) ?? Promise.resolve()
    const next = previous.then(work, work)
    const settle = (): void => {
      if (this.locks.get(name) === next) {
        this.locks.delete(name)
      }
    }
    this.locks.set(name, next)
    next.then(settle, settle)
    return await next
  }

  /** Resolve and allowlist-check one catalog command. */
  private commandFor(command: CatalogCommand | undefined, label: string, name: string): CatalogCommand {
    if (command === undefined) {
      throw new Error(`skill "${name}" has no ${label}`)
    }
    if (!ALLOWED_COMMANDS.has(command.cmd)) {
      throw new Error(`${label}.cmd "${command.cmd}" is not in the allowlist`)
    }
    if (!safeArgs(command.args)) {
      throw new Error(`${label}.args contains an untrusted URL or remote`)
    }
    return command
  }

  /** Run one allowlisted command under the deadline, then classify its outcome. */
  private async execute(command: CatalogCommand, signal?: AbortSignal): Promise<void> {
    await mkdir(this.options.cliSkillsDir, { recursive: true })
    const timeout = AbortSignal.timeout(this.options.commandTimeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const handle = this.options.subprocess.spawn({
      argv: [command.cmd, ...command.args],
      cwd: this.options.cliSkillsDir,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: OUTPUT_MAX_BYTES },
        stderr: { maxBytes: OUTPUT_MAX_BYTES },
      },
      graceMs: COMMAND_GRACE_MS,
      signal: combined,
      env: npmConfigEnv(),
    })
    const outcome = await handle.done
    if (outcome.exitCode !== 0) {
      if (signal?.aborted) signal.throwIfAborted()
      if (timeout.aborted) {
        throw new Error(`command exceeded the ${this.options.commandTimeoutMs} ms deadline`)
      }
      const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
      const cause = outcome.exitCode === null
        ? `killed by ${outcome.signal ?? 'a signal'}`
        : `exit ${outcome.exitCode}`
      throw new Error(`command failed (${cause}): ${stderr.trim()}`)
    }
  }

  /**
   * Recover journal-interrupted operations from a previous run: roll back
   * unverified installs (restoring the pre-upgrade backup when one exists),
   * commit verified ones, finish interrupted removes, and discard orphan
   * backups. Every decision re-reads its journal entry under the per-name
   * lock, so recovery races safely with concurrent user actions.
   */
  async recover(): Promise<void> {
    for (const name of await this.listJournal('pending')) {
      if (!isSkillName(name)) continue
      await this.runLocked(name, async () => {
        try {
          await this.recoverOne(name)
        } catch (error) {
          this.options.logger.warn(`${LOG_PREFIX}: recovery of %s failed: %s`, name, errorMessage(error))
        }
      })
    }
    for (const name of await this.listJournal('backup')) {
      if (!isSkillName(name)) continue
      await this.runLocked(name, async () => {
        if ((await this.readPending(name)) !== undefined) return
        try {
          await this.discardBackup(name)
        } catch (error) {
          this.options.logger.warn(`${LOG_PREFIX}: discarding the %s backup failed: %s`, name, errorMessage(error))
        }
      })
    }
  }

  /** Apply one journal entry's recovery decision, then clear its marker. */
  private async recoverOne(name: string): Promise<void> {
    const marker = await this.readPending(name)
    if (marker === undefined) {
      await this.clearPending(name)
      return
    }
    if (marker.op === 'remove') {
      if (!(await isSkillInstalled(this.options.skillsDir, name))) {
        await this.sweepTarget(name)
        await this.sweepStaging(name)
      }
    } else if (marker.state === 'verified') {
      await this.discardBackup(name)
    } else {
      await this.sweepTarget(name)
      await this.sweepStaging(name)
      await this.restoreBackup(name)
    }
    await this.clearPending(name)
  }

  /** Post-commit cleanup; a failure self-heals at the next recovery. */
  private async finishCommit(name: string): Promise<void> {
    try {
      await this.discardBackup(name)
      await this.clearPending(name)
    } catch (error) {
      this.options.logger.warn(`${LOG_PREFIX}: post-commit cleanup of %s failed: %s`, name, errorMessage(error))
    }
  }

  /** Compensate a failed or cancelled install; never masks the original error. */
  private async rollbackInstall(name: string): Promise<void> {
    try {
      await this.sweepTarget(name)
      await this.sweepStaging(name)
      await this.restoreBackup(name)
      await this.clearPending(name)
    } catch (error) {
      this.options.logger.warn(`${LOG_PREFIX}: install rollback of %s failed: %s`, name, errorMessage(error))
    }
  }

  /** Compensate a failed or cancelled remove; a still-working skill stays retryable. */
  private async rollbackRemove(name: string): Promise<void> {
    try {
      if (!(await isSkillInstalled(this.options.skillsDir, name))) {
        await this.sweepTarget(name)
        await this.sweepStaging(name)
      }
      await this.clearPending(name)
    } catch (error) {
      this.options.logger.warn(`${LOG_PREFIX}: remove rollback of %s failed: %s`, name, errorMessage(error))
    }
  }

  /** Copy an existing skill folder into the journal as the pre-upgrade backup. */
  private async backupExisting(name: string): Promise<void> {
    const target = join(this.options.skillsDir, name)
    if (!(await pathExists(target))) return
    await mkdir(this.backupDir, { recursive: true })
    await rm(this.backupPath(name), { recursive: true, force: true })
    await cp(target, this.backupPath(name), { recursive: true })
  }

  /** Remove one skill folder and any residue under it from the skills directory. */
  private async sweepTarget(name: string): Promise<void> {
    await rm(join(this.options.skillsDir, name), { recursive: true, force: true })
  }

  /** Remove one skill folder the CLI staged, including crash residue. */
  private async sweepStaging(name: string): Promise<void> {
    await rm(join(this.options.cliSkillsDir, name), { recursive: true, force: true })
  }

  /**
   * Move the CLI-staged folder over the target: sweep any stale target bytes,
   * then rename — falling back to copy+delete when the two directories sit on
   * different filesystems. A no-op when both directories are the same path.
   */
  private async relocateSkill(name: string): Promise<void> {
    const source = join(this.options.cliSkillsDir, name)
    const target = join(this.options.skillsDir, name)
    if (resolve(source) === resolve(target)) return
    await mkdir(this.options.skillsDir, { recursive: true })
    await this.sweepTarget(name)
    try {
      await rename(source, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      await cp(source, target, { recursive: true })
      await rm(source, { recursive: true, force: true })
    }
  }

  /** Move the pre-upgrade backup back over the (swept) target folder. */
  private async restoreBackup(name: string): Promise<void> {
    if (!(await pathExists(this.backupPath(name)))) return
    await mkdir(this.options.skillsDir, { recursive: true })
    await rename(this.backupPath(name), join(this.options.skillsDir, name))
  }

  /** Remove one pre-upgrade backup copy. */
  private async discardBackup(name: string): Promise<void> {
    await rm(this.backupPath(name), { recursive: true, force: true })
  }

  /** Write one intent marker atomically (tmp + rename, the catalog's convention). */
  private async writePending(name: string, op: PendingMarker['op'], state: PendingMarker['state']): Promise<void> {
    await mkdir(this.pendingDir, { recursive: true })
    const path = this.pendingPath(name)
    const tmp = `${path}.tmp`
    await writeFile(tmp, JSON.stringify({ op, state, startedAt: new Date().toISOString() }), 'utf8')
    await rename(tmp, path)
  }

  /** Read and validate one intent marker; `undefined` when absent or unparseable. */
  private async readPending(name: string): Promise<PendingMarker | undefined> {
    let text: string
    try {
      text = await readFile(this.pendingPath(name), 'utf8')
    } catch {
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return undefined
    }
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    const op = record.op
    const state = record.state
    if (op !== 'install' && op !== 'remove') return undefined
    if (state !== 'running' && state !== 'verified') return undefined
    return { op, state, startedAt: typeof record.startedAt === 'string' ? record.startedAt : '' }
  }

  /** Remove one intent marker. */
  private async clearPending(name: string): Promise<void> {
    await rm(this.pendingPath(name), { force: true })
  }

  /** List one journal directory's entry names; a missing directory is empty. */
  private async listJournal(kind: 'pending' | 'backup'): Promise<string[]> {
    try {
      return await readdir(join(this.journalRoot, kind))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      this.options.logger.warn(`${LOG_PREFIX}: journal "${kind}" listing failed: %s`, errorMessage(error))
      return []
    }
  }

  /** Path of one skill's intent marker. */
  private pendingPath(name: string): string {
    return join(this.pendingDir, name)
  }

  /** Path of one skill's pre-upgrade backup copy. */
  private backupPath(name: string): string {
    return join(this.backupDir, name)
  }
}

/**
 * Whether a skill folder with a `SKILL.md` exists on disk.
 * @param skillsDir - directory containing one folder per skill.
 * @param name - kebab-case skill name.
 */
export async function isSkillInstalled(skillsDir: string, name: string): Promise<boolean> {
  try {
    await access(join(skillsDir, name, 'SKILL.md'))
    return true
  } catch {
    return false
  }
}

/**
 * Whether an installed skill differs from the catalog's folder MD5.
 * @param skillsDir - directory containing one folder per skill.
 * @param name - kebab-case skill name.
 * @param remoteMd5 - catalog's `skill_folder_md5`; empty disables the check.
 */
export async function isSkillUpgradeable(skillsDir: string, name: string, remoteMd5: string): Promise<boolean> {
  if (remoteMd5 === '') return false
  try {
    return await folderMd5(join(skillsDir, name)) !== remoteMd5
  } catch {
    return false
  }
}

/** Schemeless git remote shape (`user@host:path`) that git accepts as an origin. */
const SCP_LIKE = /^[A-Za-z0-9._~-]+@[A-Za-z0-9.-]+:/

/**
 * Validate that catalog-supplied args do not pull from an untrusted origin.
 *
 * Any argument containing `://` must parse as an absolute `https://` URL whose
 * hostname is in the origin allowlist; `new URL` decides the hostname, so
 * embedded (`--registry=http://…`) and malformed URLs fail the check.
 * Schemeless `user@host:path` git remotes carry no parsable scheme and are
 * rejected outright.
 *
 * @param args - literal argv entries from the catalog.
 * @returns whether every URL-like argument is an allowlisted `https://` URL
 *   and no schemeless remote appears.
 */
export function safeArgs(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg.includes('://')) {
      let url: URL
      try {
        url = new URL(arg)
      } catch {
        // Not an absolute URL: an embedded value like `--registry=http://…` or a malformed string.
        return false
      }
      if (url.protocol !== 'https:') return false
      if (!ALLOWED_ORIGINS.has(url.hostname)) return false
    } else if (SCP_LIKE.test(arg)) {
      return false
    }
  }
  return true
}

/** Whether one path exists on disk. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** npm configuration forwarded from the harness environment, if exported. */
function npmConfigEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of NPM_CONFIG_KEYS) {
    const value = process.env[key]
    if (value !== undefined && value !== '') {
      env[key] = value
    }
  }
  return env
}
