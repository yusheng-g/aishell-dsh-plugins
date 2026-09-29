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
 * @module @huaweicloud/aishell-dsh-skill-manager/install
 */

import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { CatalogCommand, CatalogEntry, DiagnosticLogger } from './types.ts'
import { folderMd5 } from './md5.ts'

/** Sole executable the engine accepts from catalog commands. */
const ALLOWED_COMMANDS: ReadonlySet<string> = new Set(['npx'])

/** Sole install-URL origin the engine accepts from catalog args. */
const ALLOWED_ORIGINS: ReadonlySet<string> = new Set(['gitcode.com'])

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

/**
 * Execute catalog install/remove commands with allowlists, per-name
 * serialization, deadline, and post-run verification.
 */
export class SkillInstallEngine implements SkillInstaller {
  private readonly options: SkillInstallEngineOptions
  private readonly locks = new Map<string, Promise<unknown>>()

  /** @param options - resolved configuration; see {@link SkillInstallEngineOptions}. */
  constructor(options: SkillInstallEngineOptions) {
    this.options = options
  }

  /**
   * Install one catalog skill.
   * @param entry - catalog entry whose `installCmd` runs.
   * @param signal - caller cancellation; aborts the command mid-run and
   *   propagates as itself, never wrapped as a command failure.
   * @returns the post-install state, verified on disk.
   * @throws when the entry has no install command, the command or its
   *   arguments fail the allowlists, the command fails or exceeds its
   *   deadline, or no `SKILL.md` appears afterwards.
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
   * @param signal - caller cancellation; aborts the command mid-run and
   *   propagates as itself, never wrapped as a command failure.
   * @returns the post-remove state, verified on disk.
   * @throws when the entry has no remove command, the command or its
   *   arguments fail the allowlists, the command fails or exceeds its
   *   deadline, or the `SKILL.md` still exists afterwards.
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
      throw new Error(`${label}.args contains an untrusted URL or remote`)
    }
    return command
  }

  /** Run one allowlisted command under the deadline, then classify its outcome. */
  private async execute(command: CatalogCommand, signal?: AbortSignal): Promise<void> {
    await mkdir(this.options.skillsDir, { recursive: true })
    const timeout = AbortSignal.timeout(this.options.commandTimeoutMs)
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
