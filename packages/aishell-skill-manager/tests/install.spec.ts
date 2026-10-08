import { describe, expect, it, vi } from 'vitest'
import { access, chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { SkillInstallEngine, isSkillInstalled, isSkillUpgradeable, safeArgs } from '../src/install.ts'
import type { CatalogEntry } from '../src/types.ts'
import type { SubprocessSpawnCapability } from '../src/install.ts'

/** Rename fault injection: the next non-temp rename throws with this code. */
const renameFault = vi.hoisted(() => ({ code: undefined as string | undefined }))

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string): Promise<void> => {
      if (renameFault.code !== undefined && !from.endsWith('.tmp')) {
        const error = new Error(`injected rename fault ${renameFault.code}`) as NodeJS.ErrnoException
        error.code = renameFault.code
        renameFault.code = undefined
        throw error
      }
      return await actual.rename(from, to)
    },
  }
})

/** Silent logger for engine construction in tests. */
const silentLogger = { warn: () => {} }

/** Command deadline generous enough never to fire in ordinary tests. */
const COMMAND_TIMEOUT_MS = 120_000

/** One catalog entry with customizable install/remove commands. */
function entry(overrides?: Partial<CatalogEntry>): CatalogEntry {
  return {
    name: 'demo-skill',
    frontmatter: { description: 'Demo' },
    skillMd: '# demo',
    installCmd: { cmd: 'npx', args: ['-y', 'skills', 'add', 'https://gitcode.com/huaweicloud/huaweicloud-skills.git', '--skill', 'demo-skill', '-g', '-y'] },
    removeCmd: { cmd: 'npx', args: ['-y', 'skills', 'remove', 'demo-skill', '-g', '-y'] },
    skillFolderMd5: '',
    ...overrides,
  }
}

/** One queued fake run; the outcome settles when the side effect or the spec's signal fires. */
interface FakeRun {
  sideEffect: () => Promise<void>
  exitCode: number | null
  stderr: string
}

/** A run whose side effect never settles; only cancellation or the deadline ends it. */
function hangingRun(): FakeRun {
  return { sideEffect: () => new Promise<void>(() => {}), exitCode: 0, stderr: '' }
}

/** Fake subprocess seam; each queued run resolves when spawned. */
class FakeSubprocess implements SubprocessSpawnCapability {
  readonly spawns: SubprocessSpawnSpec[] = []
  private queue: FakeRun[] = []

  /** @param runs - runs consumed in spawn order; each runs to completion. */
  constructor(runs: FakeRun[]) {
    this.queue = [...runs]
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.spawns.push(spec)
    const run = this.queue.shift()
    if (run === undefined) {
      throw new Error('no fake run queued')
    }
    const handle: SubprocessHandle = {
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      control: undefined,
      collected: {
        stderr: { readFrom: () => ({ text: run.stderr, nextOffset: run.stderr.length, lossy: false }) },
      },
      done: new Promise<SubprocessOutcome>(resolve => {
        if (spec.signal?.aborted) {
          resolve({ exitCode: null, signal: 'SIGTERM' })
          return
        }
        spec.signal?.addEventListener('abort', () => resolve({ exitCode: null, signal: 'SIGTERM' }))
        const settle = async (): Promise<void> => {
          try {
            await run.sideEffect()
          } catch {
            // The queued side effect failing never settles the run; the outcome below does.
          }
          resolve({ exitCode: run.exitCode, signal: null })
        }
        void settle()
      }),
      terminate: () => {},
      waitForExit: async () => true,
    }
    return handle
  }
}

/** Build an engine over a fake subprocess seam. */
function makeEngine(runs: FakeRun[], skillsDir: string, commandTimeoutMs = COMMAND_TIMEOUT_MS, cliSkillsDir = cliSkillsRoot(skillsDir)): { engine: SkillInstallEngine; subprocess: FakeSubprocess } {
  const subprocess = new FakeSubprocess(runs)
  return { engine: new SkillInstallEngine({ skillsDir, cliSkillsDir, subprocess, commandTimeoutMs, logger: silentLogger }), subprocess }
}

/** Staging directory the fake CLI writes into, sibling of the skills directory. */
function cliSkillsRoot(skillsDir: string): string {
  return join(dirname(skillsDir), 'cli-skills')
}

/** Journal path for one skills directory. */
function journalPath(skillsDir: string, ...segments: string[]): string {
  return join(dirname(skillsDir), '.aishell-skill-manager', ...segments)
}

/** Skill names with a pending marker; empty when no journal exists. */
async function pendingMarkers(skillsDir: string): Promise<string[]> {
  try {
    return await readdir(journalPath(skillsDir, 'pending'))
  } catch {
    return []
  }
}

/** Skill names with a backup copy; empty when no journal exists. */
async function backupCopies(skillsDir: string): Promise<string[]> {
  try {
    return await readdir(journalPath(skillsDir, 'backup'))
  } catch {
    return []
  }
}

/** Seed one pending marker as a previous run would have left it. */
async function seedMarker(skillsDir: string, name: string, op: 'install' | 'remove', state: 'running' | 'verified'): Promise<void> {
  await mkdir(journalPath(skillsDir, 'pending'), { recursive: true })
  await writeFile(journalPath(skillsDir, 'pending', name), JSON.stringify({ op, state, startedAt: '2026-10-08T00:00:00.000Z' }), 'utf8')
}

/** Seed the pre-upgrade backup from the current target folder. */
async function seedBackup(skillsDir: string, name: string): Promise<void> {
  await mkdir(journalPath(skillsDir, 'backup'), { recursive: true })
  await cp(join(skillsDir, name), journalPath(skillsDir, 'backup', name), { recursive: true })
}

describe('safeArgs', () => {
  it('accepts the shipped catalog URL', () => {
    expect(safeArgs(['-y', 'skills', 'add', 'https://gitcode.com/huaweicloud/huaweicloud-skills.git', '--skill', 'x', '-g', '-y'])).toBe(true)
  })

  it('rejects non-https schemes', () => {
    expect(safeArgs(['git://gitcode.com/a/b.git'])).toBe(false)
    expect(safeArgs(['http://user@gitcode.com:443/a'])).toBe(false)
  })

  it('rejects a backslash-userinfo host confusion', () => {
    expect(safeArgs(['https://evil.com\\@gitcode.com/x'])).toBe(false)
  })

  it('rejects schemeless scp-style git remotes', () => {
    expect(safeArgs(['git@evil.com:org/repo.git'])).toBe(false)
    expect(safeArgs(['git@gitcode.com:org/repo.git'])).toBe(false)
  })

  it('rejects embedded and malformed URLs', () => {
    expect(safeArgs(['--registry=http://evil.com'])).toBe(false)
    expect(safeArgs(['https://'])).toBe(false)
  })

  it('ignores non-URL arguments', () => {
    expect(safeArgs(['--skill', 'demo-skill', '-g', '-y'])).toBe(true)
    expect(safeArgs(['https://evil.com'])).toBe(false)
  })
})

describe('SkillInstallEngine.install', () => {
  it('rejects a command outside the allowlist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([], dir)
      await expect(engine.install(entry({ installCmd: { cmd: '/bin/sh', args: ['-c', 'id'] } })))
        .rejects.toThrow('not in the allowlist')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects install args pointing at an untrusted origin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([], dir)
      await expect(engine.install(entry({ installCmd: { cmd: 'npx', args: ['-y', 'skills', 'add', 'https://evil.example.com/x.git'] } })))
        .rejects.toThrow('untrusted URL')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects an entry without an install command', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([], dir)
      await expect(engine.install(entry({ installCmd: undefined })))
        .rejects.toThrow('has no install_cmd')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('installs, verifies the staged SKILL.md, and relocates it with all files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const { engine, subprocess } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(cliRoot, 'demo-skill', 'references'), { recursive: true })
            await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
            await writeFile(join(cliRoot, 'demo-skill', 'references', 'a.md'), 'ref\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot)
      const outcome = await engine.install(entry())
      expect(outcome).toEqual({ installed: true, upgradeable: false })
      expect(subprocess.spawns[0]?.argv).toEqual(['npx', '-y', 'skills', 'add', 'https://gitcode.com/huaweicloud/huaweicloud-skills.git', '--skill', 'demo-skill', '-g', '-y'])
      expect(subprocess.spawns[0]?.cwd).toBe(cliRoot)
      expect(await readFile(join(installRoot, 'demo-skill', 'SKILL.md'), 'utf8')).toBe('# demo\n')
      expect(await readFile(join(installRoot, 'demo-skill', 'references', 'a.md'), 'utf8')).toBe('ref\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('replaces a stale target folder with the staged bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'old\n', 'utf8')
      await writeFile(join(target, 'stale.md'), 'stale\n', 'utf8')
      const { engine } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
            await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), 'new\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot)
      expect(await engine.install(entry())).toEqual({ installed: true, upgradeable: false })
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('new\n')
      await expect(access(join(target, 'stale.md'))).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('adopts a folder a manual CLI run left in staging', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
      await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# manual\n', 'utf8')
      const { engine } = makeEngine([
        { sideEffect: async () => {}, exitCode: 0, stderr: '' },
      ], installRoot)
      expect(await engine.install(entry())).toEqual({ installed: true, upgradeable: false })
      expect(await readFile(join(installRoot, 'demo-skill', 'SKILL.md'), 'utf8')).toBe('# manual\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('falls back to copy and delete when the rename crosses filesystems', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const { engine } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
            await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# cross\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot)
      renameFault.code = 'EXDEV'
      expect(await engine.install(entry())).toEqual({ installed: true, upgradeable: false })
      expect(await readFile(join(installRoot, 'demo-skill', 'SKILL.md'), 'utf8')).toBe('# cross\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
    } finally {
      renameFault.code = undefined
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('propagates a non-cross-device rename failure and sweeps both directories', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const { engine } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
            await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot)
      renameFault.code = 'EACCES'
      await expect(engine.install(entry())).rejects.toThrow('injected rename fault EACCES')
      await expect(access(join(installRoot, 'demo-skill'))).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      renameFault.code = undefined
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('leaves the folder in place when the CLI directory is the skills directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const { engine } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(installRoot, 'demo-skill'), { recursive: true })
            await writeFile(join(installRoot, 'demo-skill', 'SKILL.md'), '# same\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot, COMMAND_TIMEOUT_MS, installRoot)
      expect(await engine.install(entry())).toEqual({ installed: true, upgradeable: false })
      expect(await readFile(join(installRoot, 'demo-skill', 'SKILL.md'), 'utf8')).toBe('# same\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('surfaces a non-zero exit code with captured stderr', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([
        { sideEffect: async () => {}, exitCode: 3, stderr: 'registry unreachable' },
      ], join(dir, 'skills'))
      await expect(engine.install(entry())).rejects.toThrow('exit 3): registry unreachable')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails when the command succeeds but no SKILL.md appears', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([
        { sideEffect: async () => {}, exitCode: 0, stderr: '' },
      ], join(dir, 'skills'))
      await expect(engine.install(entry())).rejects.toThrow('SKILL.md not found')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('classifies a caller cancellation as an abort, not a command failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([hangingRun()], join(dir, 'skills'))
      const controller = new AbortController()
      const pending = engine.install(entry(), controller.signal)
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports a command that exceeds its deadline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const { engine } = makeEngine([hangingRun()], join(dir, 'skills'), 30)
      await expect(engine.install(entry())).rejects.toThrow(/deadline/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('forwards npm configuration and nothing else as explicit env', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      process.env.NPM_CONFIG_REGISTRY = 'https://mirror.example.com'
      process.env.NPM_CONFIG_PROXY = ''
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const { engine, subprocess } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
            await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot)
      await engine.install(entry())
      expect(subprocess.spawns[0]?.env).toEqual({ NPM_CONFIG_REGISTRY: 'https://mirror.example.com' })
      delete process.env.NPM_CONFIG_REGISTRY
      delete process.env.NPM_CONFIG_PROXY
    } finally {
      delete process.env.NPM_CONFIG_REGISTRY
      delete process.env.NPM_CONFIG_PROXY
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('serializes concurrent installs of the same skill', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const started: number[] = []
      const runs: FakeRun[] = [0, 1].map(i => ({
        sideEffect: async () => {
          started.push(i)
          await new Promise(resolve => setTimeout(resolve, i === 0 ? 30 : 5))
          await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
          await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
        },
        exitCode: 0,
        stderr: '',
      }))
      const { engine } = makeEngine(runs, installRoot)
      await Promise.all([engine.install(entry()), engine.install(entry())])
      expect(started).toEqual([0, 1])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('leaves no target folder, no staging folder, and no marker when a fresh install fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const { engine } = makeEngine([
        { sideEffect: async () => {}, exitCode: 1, stderr: 'boom' },
      ], installRoot)
      await expect(engine.install(entry())).rejects.toThrow('exit 1')
      await expect(access(join(installRoot, 'demo-skill'))).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sweeps the half-written staging folder when an install is aborted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      let wrote = false
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
          await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# partial\n', 'utf8')
          wrote = true
          await new Promise<void>(() => {})
        }, exitCode: 0, stderr: '' },
      ], installRoot)
      const controller = new AbortController()
      const pending = engine.install(entry(), controller.signal)
      await vi.waitFor(() => { if (!wrote) throw new Error('partial write not started') })
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      await expect(access(join(installRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sweeps both directories when a zero-exit install leaves no SKILL.md', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await mkdir(join(cliRoot, 'demo-skill', 'references'), { recursive: true })
          await writeFile(join(cliRoot, 'demo-skill', 'references', 'a.md'), 'junk\n', 'utf8')
        }, exitCode: 0, stderr: '' },
      ], installRoot)
      await expect(engine.install(entry())).rejects.toThrow('SKILL.md not found')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      await expect(access(join(installRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('restores the previous folder bytes when an upgrade fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(join(target, 'notes'), { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'old\n', 'utf8')
      await writeFile(join(target, 'notes', 'x.md'), 'oldx\n', 'utf8')
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
          await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), 'new\n', 'utf8')
        }, exitCode: 1, stderr: 'boom' },
      ], installRoot)
      await expect(engine.install(entry())).rejects.toThrow('exit 1')
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('old\n')
      expect(await readFile(join(target, 'notes', 'x.md'), 'utf8')).toBe('oldx\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
      expect(await backupCopies(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('commits a successful upgrade and discards the backup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'old\n', 'utf8')
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
          await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), 'new\n', 'utf8')
        }, exitCode: 0, stderr: '' },
      ], installRoot)
      expect(await engine.install(entry())).toEqual({ installed: true, upgradeable: false })
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('new\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
      expect(await backupCopies(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('restores the previous folder bytes when an upgrade is aborted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'old\n', 'utf8')
      let staged = false
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
          await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), 'new\n', 'utf8')
          staged = true
          await new Promise<void>(() => {})
        }, exitCode: 0, stderr: '' },
      ], installRoot)
      const controller = new AbortController()
      const pending = engine.install(entry(), controller.signal)
      await vi.waitFor(() => { if (!staged) throw new Error('staging write not started') })
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('old\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('warns and keeps the original error when the rollback itself fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    const warn = vi.fn()
    const installRoot = join(dir, 'skills')
    const cliRoot = cliSkillsRoot(installRoot)
    const staged = join(cliRoot, 'demo-skill')
    try {
      const engine = new SkillInstallEngine({
        skillsDir: installRoot,
        cliSkillsDir: cliRoot,
        subprocess: new FakeSubprocess([
          { sideEffect: async () => {
            await mkdir(staged, { recursive: true })
            await writeFile(join(staged, 'SKILL.md'), '# partial\n', 'utf8')
            await chmod(staged, 0o500)
          }, exitCode: 1, stderr: 'boom' },
        ]),
        commandTimeoutMs: COMMAND_TIMEOUT_MS,
        logger: { warn },
      })
      await expect(engine.install(entry())).rejects.toThrow('exit 1')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('install rollback'), 'demo-skill', expect.any(String))
    } finally {
      await chmod(staged, 0o700).catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('SkillInstallEngine.remove', () => {
  it('removes the target folder and staging residue after the CLI succeeds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remove-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      await mkdir(join(installRoot, 'demo-skill'), { recursive: true })
      await writeFile(join(installRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
      await mkdir(join(cliRoot, 'demo-skill', 'references'), { recursive: true })
      await writeFile(join(cliRoot, 'demo-skill', 'references', 'a.md'), 'residue\n', 'utf8')
      const { engine } = makeEngine([
        { sideEffect: async () => {}, exitCode: 0, stderr: '' },
      ], installRoot)
      expect(await engine.remove(entry())).toEqual({ installed: false, upgradeable: false })
      await expect(access(join(installRoot, 'demo-skill'))).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a still-working skill when a remove is aborted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remove-'))
    try {
      const installRoot = join(dir, 'skills')
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# demo\n', 'utf8')
      const { engine } = makeEngine([hangingRun()], installRoot)
      const controller = new AbortController()
      const pending = engine.remove(entry(), controller.signal)
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('# demo\n')
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sweeps the residue in both directories when a failed remove already deleted the SKILL.md', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remove-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(join(target, 'references'), { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# demo\n', 'utf8')
      await writeFile(join(target, 'references', 'a.md'), 'x\n', 'utf8')
      await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await rm(join(target, 'SKILL.md'), { force: true })
        }, exitCode: 1, stderr: 'boom' },
      ], installRoot)
      await expect(engine.remove(entry())).rejects.toThrow('exit 1')
      await expect(access(target)).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('warns and keeps the original error when the remove rollback fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remove-'))
    const warn = vi.fn()
    const installRoot = join(dir, 'skills')
    const pendingDir = journalPath(installRoot, 'pending')
    try {
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# demo\n', 'utf8')
      const engine = new SkillInstallEngine({
        skillsDir: installRoot,
        cliSkillsDir: cliSkillsRoot(installRoot),
        subprocess: new FakeSubprocess([
          { sideEffect: async () => {
            await chmod(pendingDir, 0o500)
          }, exitCode: 0, stderr: '' },
        ]),
        commandTimeoutMs: COMMAND_TIMEOUT_MS,
        logger: { warn },
      })
      await expect(engine.remove(entry())).rejects.toThrow(/EACCES|permission denied/)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('remove rollback'), 'demo-skill', expect.any(String))
    } finally {
      await chmod(pendingDir, 0o700).catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('SkillInstallEngine.recover', () => {
  it('restores the pre-upgrade backup for an interrupted upgrade', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'old\n', 'utf8')
      await seedBackup(installRoot, 'demo-skill')
      await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
      await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), 'new\n', 'utf8')
      await seedMarker(installRoot, 'demo-skill', 'install', 'running')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('old\n')
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
      expect(await backupCopies(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('removes a half-written folder in both directories for an interrupted fresh install', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# partial\n', 'utf8')
      await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
      await writeFile(join(cliRoot, 'demo-skill', 'SKILL.md'), '# staged\n', 'utf8')
      await seedMarker(installRoot, 'demo-skill', 'install', 'running')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      await expect(access(target)).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('commits a verified install and discards its backup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'old\n', 'utf8')
      await seedBackup(installRoot, 'demo-skill')
      await writeFile(join(target, 'SKILL.md'), 'final\n', 'utf8')
      await seedMarker(installRoot, 'demo-skill', 'install', 'verified')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('final\n')
      expect(await pendingMarkers(installRoot)).toEqual([])
      expect(await backupCopies(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps the folder for an interrupted remove with the SKILL.md present', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# demo\n', 'utf8')
      await seedMarker(installRoot, 'demo-skill', 'remove', 'running')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('# demo\n')
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sweeps the residue in both directories for an interrupted remove without the SKILL.md', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const cliRoot = cliSkillsRoot(installRoot)
      const target = join(installRoot, 'demo-skill')
      await mkdir(join(target, 'references'), { recursive: true })
      await writeFile(join(target, 'references', 'a.md'), 'x\n', 'utf8')
      await mkdir(join(cliRoot, 'demo-skill'), { recursive: true })
      await seedMarker(installRoot, 'demo-skill', 'remove', 'running')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      await expect(access(target)).rejects.toThrow()
      await expect(access(join(cliRoot, 'demo-skill'))).rejects.toThrow()
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never touches a skill folder without a pending marker', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const target = join(installRoot, 'manual-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# manual\n', 'utf8')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('# manual\n')
      await expect(access(journalPath(installRoot))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('discards an orphan backup and leaves the target alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), 'current\n', 'utf8')
      await seedBackup(installRoot, 'demo-skill')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('current\n')
      expect(await backupCopies(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clears an unparseable marker and leaves the target alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      const target = join(installRoot, 'demo-skill')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'SKILL.md'), '# keep\n', 'utf8')
      await mkdir(journalPath(installRoot, 'pending'), { recursive: true })
      await writeFile(journalPath(installRoot, 'pending', 'demo-skill'), 'not json{', 'utf8')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('# keep\n')
      expect(await pendingMarkers(installRoot)).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('skips journal entries outside the skill-name grammar', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    try {
      const installRoot = join(dir, 'skills')
      await mkdir(journalPath(installRoot, 'pending'), { recursive: true })
      await writeFile(journalPath(installRoot, 'pending', 'UPPER'), 'x', 'utf8')
      const { engine } = makeEngine([], installRoot)
      await engine.recover()
      expect(await pendingMarkers(installRoot)).toEqual(['UPPER'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('warns and keeps the marker when one recovery entry fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    const warn = vi.fn()
    const target = join(dir, 'skills', 'demo-skill')
    try {
      const installRoot = join(dir, 'skills')
      await mkdir(join(target, 'references'), { recursive: true })
      await writeFile(join(target, 'references', 'a.md'), 'x\n', 'utf8')
      await chmod(target, 0o500)
      await seedMarker(installRoot, 'demo-skill', 'remove', 'running')
      const engine = new SkillInstallEngine({
        skillsDir: installRoot,
        cliSkillsDir: cliSkillsRoot(installRoot),
        subprocess: new FakeSubprocess([]),
        commandTimeoutMs: COMMAND_TIMEOUT_MS,
        logger: { warn },
      })
      await engine.recover()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('recovery of'), 'demo-skill', expect.any(String))
      expect(await pendingMarkers(installRoot)).toEqual(['demo-skill'])
    } finally {
      await chmod(target, 0o700).catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('warns when the journal directory cannot be listed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    const warn = vi.fn()
    try {
      const installRoot = join(dir, 'skills')
      await mkdir(journalPath(installRoot), { recursive: true })
      await writeFile(journalPath(installRoot, 'pending'), 'not a directory', 'utf8')
      const engine = new SkillInstallEngine({
        skillsDir: installRoot,
        cliSkillsDir: cliSkillsRoot(installRoot),
        subprocess: new FakeSubprocess([]),
        commandTimeoutMs: COMMAND_TIMEOUT_MS,
        logger: { warn },
      })
      await engine.recover()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('journal "pending" listing failed'), expect.any(String))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('warns when discarding an orphan backup fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-recover-'))
    const warn = vi.fn()
    const orphan = join(dir, '.aishell-skill-manager', 'backup', 'demo-skill')
    try {
      const installRoot = join(dir, 'skills')
      await mkdir(join(orphan, 'references'), { recursive: true })
      await writeFile(join(orphan, 'references', 'a.md'), 'x\n', 'utf8')
      await chmod(orphan, 0o500)
      const engine = new SkillInstallEngine({
        skillsDir: installRoot,
        cliSkillsDir: cliSkillsRoot(installRoot),
        subprocess: new FakeSubprocess([]),
        commandTimeoutMs: COMMAND_TIMEOUT_MS,
        logger: { warn },
      })
      await engine.recover()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('discarding the %s backup failed'), 'demo-skill', expect.any(String))
    } finally {
      await chmod(orphan, 0o700).catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('installed-state helpers', () => {
  it('isSkillInstalled reads the SKILL.md presence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-state-'))
    try {
      const skillsDir = join(dir, 'skills')
      await mkdir(join(skillsDir, 'present'), { recursive: true })
      await writeFile(join(skillsDir, 'present', 'SKILL.md'), 'x', 'utf8')
      expect(await isSkillInstalled(skillsDir, 'present')).toBe(true)
      expect(await isSkillInstalled(skillsDir, 'absent')).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('isSkillUpgradeable compares the folder digest and needs a remote MD5', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-state-'))
    try {
      const skillsDir = join(dir, 'skills')
      await mkdir(join(skillsDir, 'demo-skill'), { recursive: true })
      await writeFile(join(skillsDir, 'demo-skill', 'SKILL.md'), 'x', 'utf8')
      expect(await isSkillUpgradeable(skillsDir, 'demo-skill', '')).toBe(false)
      expect(await isSkillUpgradeable(skillsDir, 'demo-skill', '00000000000000000000000000000000')).toBe(true)
      expect(await isSkillUpgradeable(skillsDir, 'absent', '00000000000000000000000000000000')).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

vi.setConfig({ testTimeout: 10_000 })
