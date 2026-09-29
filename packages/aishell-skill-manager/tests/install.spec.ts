import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { SkillInstallEngine, isSkillInstalled, isSkillUpgradeable, safeArgs } from '../src/install.ts'
import type { CatalogEntry } from '../src/types.ts'
import type { SubprocessSpawnCapability } from '../src/install.ts'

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
function makeEngine(runs: FakeRun[], skillsDir: string, commandTimeoutMs = COMMAND_TIMEOUT_MS): { engine: SkillInstallEngine; subprocess: FakeSubprocess } {
  const subprocess = new FakeSubprocess(runs)
  return { engine: new SkillInstallEngine({ skillsDir, subprocess, commandTimeoutMs, logger: silentLogger }), subprocess }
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

  it('installs, verifies the SKILL.md, and reports state', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-install-'))
    try {
      const installRoot = join(dir, 'skills')
      const { engine, subprocess } = makeEngine([
        {
          sideEffect: async () => {
            await mkdir(join(installRoot, 'demo-skill'), { recursive: true })
            await writeFile(join(installRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], installRoot)
      const outcome = await engine.install(entry())
      expect(outcome).toEqual({ installed: true, upgradeable: false })
      expect(subprocess.spawns[0]?.argv).toEqual(['npx', '-y', 'skills', 'add', 'https://gitcode.com/huaweicloud/huaweicloud-skills.git', '--skill', 'demo-skill', '-g', '-y'])
      expect(subprocess.spawns[0]?.cwd).toBe(installRoot)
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
      const { engine, subprocess } = makeEngine([
        {
          sideEffect: async () => {
            const skillsDir = join(dir, 'skills', 'demo-skill')
            await mkdir(skillsDir, { recursive: true })
            await writeFile(join(skillsDir, 'SKILL.md'), '# demo\n', 'utf8')
          },
          exitCode: 0,
          stderr: '',
        },
      ], join(dir, 'skills'))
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
      const started: number[] = []
      const runs: FakeRun[] = [0, 1].map(i => ({
        sideEffect: async () => {
          started.push(i)
          await new Promise(resolve => setTimeout(resolve, i === 0 ? 30 : 5))
          await mkdir(join(installRoot, 'demo-skill'), { recursive: true })
          await writeFile(join(installRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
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
})

describe('SkillInstallEngine.remove', () => {
  it('removes an installed skill and verifies it is gone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remove-'))
    try {
      const installRoot = join(dir, 'skills')
      await mkdir(join(installRoot, 'demo-skill'), { recursive: true })
      await writeFile(join(installRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
      const { engine } = makeEngine([
        { sideEffect: async () => {
          await rm(join(installRoot, 'demo-skill'), { recursive: true, force: true })
        }, exitCode: 0, stderr: '' },
      ], installRoot)
      expect(await engine.remove(entry())).toEqual({ installed: false, upgradeable: false })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails when the command succeeds but the SKILL.md remains', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remove-'))
    try {
      const installRoot = join(dir, 'skills')
      await mkdir(join(installRoot, 'demo-skill'), { recursive: true })
      await writeFile(join(installRoot, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
      const { engine } = makeEngine([
        { sideEffect: async () => {}, exitCode: 0, stderr: '' },
      ], installRoot)
      await expect(engine.remove(entry())).rejects.toThrow('SKILL.md still exists')
    } finally {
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
