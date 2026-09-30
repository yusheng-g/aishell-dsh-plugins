/**
 * ops-deploy credential-rotation behavior.
 *
 * A stdio child's environment is fixed at spawn, so rotating credentials in
 * aishell-credentials can only reach the MCP subprocess by replacing it. These
 * tests pin the two properties that make that safe: a rotation restarts the
 * entry with the new env, and an unchanged env does NOT restart it (so a
 * clear-then-restore, or a repeated event, cannot churn the child).
 *
 * The Loader is faked rather than booted: what matters here is which calls
 * ops-deploy makes, not what Cordis does with them.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

/** Credential values the mocked store returns, keyed by store account name. */
const credentials = new Map<string, string>()

vi.mock('@huaweicloud/aishell-dsh-credentials-store', () => ({
  createCredentialsStore: () => ({
    get: (account: string) => credentials.get(account),
    set: (account: string, value: string) => { credentials.set(account, value) },
    delete: (account: string) => { credentials.delete(account) },
    has: (account: string) => credentials.has(account),
  }),
}))

const { apply } = await import('../src/index.ts')

/** Options the fake Loader was asked to create, in call order. */
let created: Record<string, unknown>[] = []
/** The entry the fake Loader reports as live, when one exists. */
let liveEntry: { id: string, options: { config?: unknown }, update: ReturnType<typeof vi.fn> } | undefined
/** Event listeners registered through ctx.on. */
const listeners = new Map<string, (() => void)[]>()

/** Minimal Context stand-in exposing only what apply() touches. */
function makeCtx(): { ctx: never, logger: { info: ReturnType<typeof vi.fn>, warn: ReturnType<typeof vi.fn> } } {
  const logger = { info: vi.fn(), warn: vi.fn() }
  const ctx = {
    logger: () => logger,
    on: (name: string, handler: () => void) => {
      const list = listeners.get(name) ?? []
      list.push(handler)
      listeners.set(name, list)
    },
    loader: {
      create: (options: Record<string, unknown>) => {
        created.push(options)
        return Promise.resolve(String(options.id))
      },
      entries: () => (liveEntry ? [liveEntry] : []),
    },
  }
  return { ctx: ctx as never, logger }
}

/** Fire every listener registered for an event name. */
function emit(name: string): void {
  for (const handler of listeners.get(name) ?? []) handler()
}

/** The env of the entry options passed to a create/update call. */
function envOf(options: { config?: unknown }): Record<string, string> | undefined {
  return (options.config as { env?: Record<string, string> } | undefined)?.env
}

beforeEach(() => {
  credentials.clear()
  created = []
  liveEntry = undefined
  listeners.clear()
})

describe('ops-deploy — initial mount', () => {
  it('passes the stored credentials into the child env', () => {
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')
    const { ctx } = makeCtx()

    apply(ctx, {})

    expect(created).toHaveLength(1)
    expect(created[0].id).toBe('mcp-huaweicloud-ops-deploy')
    expect(envOf(created[0])).toMatchObject({
      HW_ACCESS_KEY: 'AK1',
      HW_SECRET_KEY: 'SK1',
      HW_REGION_NAME: 'cn-north-4',
    })
  })

  it('mounts with a region only, and warns, when no credentials are stored', () => {
    const { ctx, logger } = makeCtx()

    apply(ctx, {})

    const env = envOf(created[0]) ?? {}
    expect(env.HW_ACCESS_KEY).toBeUndefined()
    expect(env.HW_SECRET_KEY).toBeUndefined()
    expect(env.HW_REGION_NAME).toBe('cn-north-4')
    expect(logger.warn).toHaveBeenCalled()
  })

  it('attaches a SecurityToken only when one is stored', () => {
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')
    credentials.set('HW_SECURITY_TOKEN', 'STS1')
    const { ctx } = makeCtx()

    apply(ctx, {})

    expect(envOf(created[0])?.HW_SECURITY_TOKEN).toBe('STS1')
  })
})

describe('ops-deploy — credential rotation', () => {
  /** Boot with credentials stored, plus a live entry to restart. */
  function bootWithLiveEntry(): { logger: { info: ReturnType<typeof vi.fn>, warn: ReturnType<typeof vi.fn> } } {
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')
    const { ctx, logger } = makeCtx()
    apply(ctx, {})
    const update = vi.fn(() => Promise.resolve())
    liveEntry = { id: 'mcp-huaweicloud-ops-deploy', options: created[0], update }
    return { logger }
  }

  it('restarts the entry with the new env when credentials change', () => {
    bootWithLiveEntry()
    credentials.set('HW_ACCESS_KEY', 'AK2')
    credentials.set('HW_SECRET_KEY', 'SK2')

    emit('aishell/credentials-updated')

    expect(liveEntry?.update).toHaveBeenCalledTimes(1)
    const options = liveEntry?.update.mock.calls[0][0] as { config: unknown }
    expect(envOf(options)).toMatchObject({ HW_ACCESS_KEY: 'AK2', HW_SECRET_KEY: 'SK2' })
    // A restart must not mount a second entry.
    expect(created).toHaveLength(1)
  })

  it('drops a SecurityToken the new credential pair no longer has', () => {
    bootWithLiveEntry()
    // Simulate the child having started with a token.
    liveEntry = {
      id: 'mcp-huaweicloud-ops-deploy',
      options: { config: { env: { HW_REGION_NAME: 'cn-north-4', HW_ACCESS_KEY: 'AK1', HW_SECRET_KEY: 'SK1', HW_SECURITY_TOKEN: 'STS1' } } },
      update: vi.fn(() => Promise.resolve()),
    }

    emit('aishell/credentials-updated')

    const options = liveEntry.update.mock.calls[0][0] as { config: unknown }
    expect(envOf(options)).not.toHaveProperty('HW_SECURITY_TOKEN')
  })

  it('does not restart when the env is unchanged', () => {
    bootWithLiveEntry()

    emit('aishell/credentials-updated')

    expect(liveEntry?.update).not.toHaveBeenCalled()
  })

  it('does not restart on a clear-then-restore that yields the same env', () => {
    bootWithLiveEntry()
    // Same values written again — a no-op rotation must not churn the child.
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')

    emit('aishell/credentials-updated')

    expect(liveEntry?.update).not.toHaveBeenCalled()
  })

  it('re-mounts when the entry is gone', () => {
    bootWithLiveEntry()
    liveEntry = undefined
    credentials.set('HW_ACCESS_KEY', 'AK2')
    credentials.set('HW_SECRET_KEY', 'SK2')

    emit('aishell/credentials-updated')

    expect(created).toHaveLength(2)
    expect(envOf(created[1])).toMatchObject({ HW_ACCESS_KEY: 'AK2', HW_SECRET_KEY: 'SK2' })
  })
})
