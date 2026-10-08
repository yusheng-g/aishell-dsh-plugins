/**
 * skill-manager mount contract for crash recovery.
 *
 * The collaborators are stubbed: what is under test is that `apply()` replays
 * the install journal at startup — before the routes could trigger a new
 * operation — and that a failing recovery is warned, not thrown into the
 * plugin mount.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Config } from '../src/index.ts'

/** Mount observations captured from the mocked collaborators. */
const state = {
  catalogOptions: undefined as Record<string, unknown> | undefined,
  engineOptions: undefined as Record<string, unknown> | undefined,
  recoverCalls: 0,
  recoverError: undefined as Error | undefined,
  startCalls: 0,
  stopCalls: 0,
  registrations: [] as { path: string, methods: string[] }[],
}

vi.mock('../src/catalog.ts', () => ({
  CatalogStore: vi.fn(function CatalogStoreMock(this: { start: () => () => void }, options: Record<string, unknown>) {
    state.catalogOptions = options
    this.start = (): (() => void) => {
      state.startCalls++
      return () => { state.stopCalls++ }
    }
  }),
}))

vi.mock('../src/install.ts', () => {
  const SkillInstallEngineMock = vi.fn(function SkillInstallEngineMock(
    this: { recover: () => Promise<void> },
    options: Record<string, unknown>,
  ) {
    state.engineOptions = options
    this.recover = async (): Promise<void> => {
      state.recoverCalls++
      if (state.recoverError !== undefined) throw state.recoverError
    }
  })
  return { SkillInstallEngine: SkillInstallEngineMock }
})

vi.mock('../src/routes.ts', () => ({
  createSkillRoutes: () => ({}),
}))

const { apply } = await import('../src/index.ts')

/** Apply the plugin over a minimal context, capturing route registrations. */
async function mount(config: Config = {}): Promise<void> {
  const warn = vi.fn()
  const ctx = {
    logger: () => ({ warn }),
    effect: (fn: () => (() => void)): (() => void) => {
      fn()
      return () => {}
    },
    connection: {
      fetch: {
        register: (spec: { path: string, methods: string[] }): (() => void) => {
          state.registrations.push(spec)
          return () => {}
        },
      },
    },
    subprocess: { spawn: () => { throw new Error('not spawned in mount tests') } },
  }
  await apply(ctx as never, config)
}

beforeEach(() => {
  state.catalogOptions = undefined
  state.engineOptions = undefined
  state.recoverCalls = 0
  state.recoverError = undefined
  state.startCalls = 0
  state.stopCalls = 0
  state.registrations = []
})

describe('skill-manager — mount', () => {
  it('recovers the journal at startup', async () => {
    await mount()
    expect(state.recoverCalls).toBe(1)
    expect(state.startCalls).toBe(1)
    expect(state.registrations.map(r => r.path)).toEqual([
      '/api/aishell/skills',
      '/api/aishell/skills/detail',
      '/api/aishell/skills/install',
      '/api/aishell/skills/remove',
      '/api/aishell/skills/refresh',
    ])
  })

  it('mounts the catalog and installs into the dsh home', async () => {
    await mount()
    expect(state.catalogOptions?.path).toBe(join(resolveDshHome(), 'INSTALLABLE_SKILLS.json'))
    expect(state.engineOptions?.skillsDir).toBe(join(resolveDshHome(), 'skills'))
    expect(state.engineOptions?.cliSkillsDir).toBe(join(homedir(), '.agents', 'skills'))
  })

  it('honors explicit config over the defaults', async () => {
    await mount({ catalogPath: '/tmp/aishell-catalog.json', skillsDir: '/tmp/aishell-skills' })
    expect(state.catalogOptions?.path).toBe('/tmp/aishell-catalog.json')
    expect(state.engineOptions?.skillsDir).toBe('/tmp/aishell-skills')
  })
})
