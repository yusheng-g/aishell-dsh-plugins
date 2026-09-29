/**
 * Install engine: execute catalog-supplied install/remove commands under the
 * original security invariants.
 *
 * The catalog is fetched from a remote repository; a MITM or repository
 * compromise could inject an arbitrary program or point the install URL at an
 * attacker host. Both defenses are fixed invariants, deliberately not plugin
 * configuration: the command must be `npx` and any URL-like argument's host
 * must be `gitcode.com` — the sole command and origin the shipped catalog
 * uses. Execution goes through the `ctx.subprocess` seam with an explicit argv
 * (never shell-interpreted) over the seam's scrubbed parent environment, plus
 * an explicit npm-config pass-through; a post-run `SKILL.md` check verifies
 * the command actually installed (or removed) the skill it claimed to.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/install
 */

import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { CatalogCommand, CatalogEntry } from './types.ts'
import { folderMd5 } from './md5.ts'

/** Sole executable the engine accepts from catalog commands. */
const ALLOWED_COMMANDS: ReadonlySet<string> = new Set(['npx'])

/** Sole install-URL origin the engine accepts from catalog args. */
const ALLOWED_ORIGINS: ReadonlySet<string> = new Set(['gitcode.com'])

/** Per-command wall-clock deadline, mirroring the original plugin's timeout. */
const COMMAND_TIMEOUT_MS = 120_000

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

/** Engine-local diagnostic logger (`ctx.logger(name)` provides it). */
export type InstallLogger = { warn(format: any, ...args: any[]): void }

/** Construction options for {@link SkillInstallEngine}. */
export interface SkillInstallEngineOptions {
  /** Directory catalog skills install into (contains one folder per skill). */
  readonly skillsDir: string
  /** Subprocess seam used to execute catalog commands. */
  readonly subprocess: SubprocessRuntime
  /** Diagnostic logger. */
  readonly logger: InstallLogger
}

/** Outcome of one successful install or remove. */
export interface InstallOutcome {
  /** Whether the skill is installed after the command ran. */
  readonly installed: boolean
  /** Installed and differing from the catalog's folder MD5. */
  readonly upgradeable: boolean
}

/**
 * Execute catalog install/remove commands with allowlists, per-name
 * serialization, deadline, and post-run verification.
 */
export class SkillInstallEngine {
  private readonly options: SkillInstallEngineOptions
  private readonly locks = new Map<string, Promise<unknown>>()

  /** @param options - resolved configuration; see {@link SkillInstallEngineOptions}. */
  constructor(options: SkillInstallEngineOptions) {
    this.options = options
  }

  /**
   * Install one catalog skill.
   * @param entry - catalog entry whose `installCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run.
   * @returns the post-install state, verified on disk.
   * @throws when the entry has no install command, the command or its
   *   arguments fail the allowlists, the command fails, or no `SKILL.md`
   *   appears afterwards.
   */
  async install(entry: CatalogEntry, signal?: AbortSignal): Promise<InstallOutcome> {
    return await this.runLocked(entry.name, async () => {
      const command = this.commandFor(entry.installCmd, 'install_cmd', entry.name)
      await this.execute(command, signal)
      if (!(await isSkillInstalled(this.options.skillsDir, entry.name))) {
        throw new Error('install command succeeded but SKILL.md not found')
      }
      return {
        installed: true,
        upgradeable: await isSkillUpgradeable(this.options.skillsDir, entry.name, entry.skillFolderMd5),
      }
    })
  }

  /**
   * Remove one catalog skill.
   * @param entry - catalog entry whose `removeCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run.
   * @returns the post-remove state, verified on disk.
   * @throws when the entry has no remove command, the command or its
   *   arguments fail the allowlists, the command fails, or the `SKILL.md`
   *   still exists afterwards.
   */
  async remove(entry: CatalogEntry, signal?: AbortSignal): Promise<InstallOutcome> {
    return await this.runLocked(entry.name, async () => {
      const command = this.commandFor(entry.removeCmd, 'remove_cmd', entry.name)
      await this.execute(command, signal)
      if (await isSkillInstalled(this.options.skillsDir, entry.name)) {
        throw new Error('remove command succeeded but SKILL.md still exists')
      }
      return { installed: false, upgradeable: false }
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
      throw new Error(`${label}.args contains an untrusted URL`)
    }
    return command
  }

  /** Run one allowlisted command with deadline, then classify its outcome. */
  private async execute(command: CatalogCommand, signal?: AbortSignal): Promise<void> {
    await mkdir(this.options.skillsDir, { recursive: true })
    const timeout = AbortSignal.timeout(COMMAND_TIMEOUT_MS)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const handle = this.options.subprocess.spawn({
      argv: [command.cmd, ...command.args],
      cwd: this.options.skillsDir,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: OUTPUT_MAX_BYTES },
        stderr: { maxBytes: OUTPUT_MAX_BYTES },
      },
      graceMs: COMMAND_GRACE_MS,
      signal: combined,
      env: npmConfigEnv(),
    })
    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      throw new Error(String(error instanceof Error ? error.message : error))
    }
    if (outcome.exitCode !== 0) {
      const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
      const cause = outcome.exitCode === null
        ? `killed by ${outcome.signal ?? 'a signal'}`
        : `exit ${outcome.exitCode}`
      throw new Error(`command failed (${cause}): ${stderr.trim()}`)
    }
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

/**
 * Validate that catalog-supplied args do not pull from an untrusted origin.
 * @param args - literal argv entries from the catalog.
 * @returns whether every URL-like argument's host is in the origin allowlist.
 */
export function safeArgs(args: readonly string[]): boolean {
  for (const arg of args) {
    const rest = arg.startsWith('https://') ? arg.slice('https://'.length)
      : arg.startsWith('http://') ? arg.slice('http://'.length)
        : arg.startsWith('git://') ? arg.slice('git://'.length)
          : undefined
    if (rest === undefined) continue
    // Strip any "user@" prefix and ":port" suffix, then require the allowlisted host.
    const authority = rest.split('/')[0] ?? ''
    const host = authority.split('@').pop() ?? ''
    const hostName = host.split(':')[0] ?? ''
    if (!ALLOWED_ORIGINS.has(hostName)) {
      return false
    }
  }
  return true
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
