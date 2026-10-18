/**
 * Reconcile decision table and race guards.
 *
 * These pin the behavior that replaced the old one-shot boot check: the
 * status is re-derived from the store on demand, the `credentialsStored` flag
 * and the `accessKeyIdHint` are reconciled as independent facts, and a
 * verification in flight when the store is cleared (or rotated) must not
 * record a hint for credentials that are no longer there.
 *
 * Driven through `createCredentialReconciler` with a `MemoryBackend` and a
 * controllable verifier — never a real keyring or IAM call (docs/memory.md §15).
 */

import { describe, it, expect, vi } from 'vitest'
import { createCredentialReconciler } from '../src/reconcile.ts'
import { MemoryBackend } from '@huaweidevtools/aishell-dsh-credentials-store'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'

/** Account names the reconciler reads (mirrors src/index.ts). */
const ACCOUNTS = {
  accessKey: 'HW_ACCESS_KEY',
  secretKey: 'HW_SECRET_KEY',
  securityToken: 'HW_SECURITY_TOKEN',
} as const

/** A controllable verifier: resolves each in-flight call on demand, in FIFO order. */
interface ControllableVerify {
  readonly fn: (ak: string, sk: string, token?: string) => Promise<string>
  /** Resolve the oldest pending call with `name`. */
  readonly resolve: (name: string) => void
  /** Reject the oldest pending call with the error. */
  readonly reject: (error: Error) => void
  /** How many times the verifier was called. */
  readonly calls: () => number
  /** How many calls are still awaiting a resolve/reject. */
  readonly pending: () => number
}

function controllableVerify(): ControllableVerify {
  let calls = 0
  let live = 0
  const queue: Array<(name: string) => void> = []
  const rejectQueue: Array<(error: Error) => void> = []
  const fn = vi.fn((_ak: string, _sk: string, _token?: string): Promise<string> => {
    calls += 1
    live += 1
    return new Promise<string>((resolve, reject) => {
      queue.push((name) => { live -= 1; resolve(name) })
      rejectQueue.push((error) => { live -= 1; reject(error) })
    })
  })
  return {
    fn,
    calls: () => calls,
    pending: () => live,
    resolve: (name: string): void => { queue.shift()?.(name); rejectQueue.shift() },
    reject: (error: Error): void => { rejectQueue.shift()?.(error); queue.shift() },
  }
}

/** The recorded mirror the reconciler reads and the routes-style harness writes. */
interface Mirror {
  stored: boolean
  hint: string | null
}

/** Reconciler harness bound to a fresh store, mirror, and recorded-ops log. */
interface Harness {
  readonly store: MemoryBackend
  readonly reconcile: () => void
  readonly resetVerifyBaseline: () => void
  readonly mirror: Mirror
  /** Every `recordStatus` call, in order. */
  readonly ops: SettingsPathOp[][]
  readonly verify: ControllableVerify
}

function setup(): Harness {
  const store = new MemoryBackend()
  const mirror: Mirror = { stored: false, hint: null }
  const ops: SettingsPathOp[][] = []
  const verify = controllableVerify()
  const reconciler = createCredentialReconciler({
    store,
    verify: verify.fn,
    recordStatus: (batch) => {
      ops.push([...batch])
      for (const op of batch) {
        if (op.path[0] === 'credentialsStored') {
          mirror.stored = op.op === 'set' && op.value === true
        } else if (op.path[0] === 'accessKeyIdHint') {
          const name = op.op === 'set' && typeof op.value === 'string' ? op.value : ''
          mirror.hint = name.length > 0 ? name : null
        }
      }
    },
    readStored: () => mirror.stored,
    readHint: () => mirror.hint,
    accounts: ACCOUNTS,
  })
  return { store, reconcile: reconciler.reconcile, resetVerifyBaseline: reconciler.resetVerifyBaseline, mirror, ops, verify }
}

/** Plant AK/SK (and optional token) into the store. */
function plant(store: MemoryBackend, ak: string, sk: string, token?: string): void {
  store.set(ACCOUNTS.accessKey, ak)
  store.set(ACCOUNTS.secretKey, sk)
  if (token !== undefined) store.set(ACCOUNTS.securityToken, token)
}

/** Flatten recorded ops to a compact string for assertion messages. */
function flat(ops: SettingsPathOp[][]): string[] {
  return ops.flat().map(o => `${o.op}:${o.path.join('.')}`)
}

describe('reconcile — boot and transitions', () => {
  it('records credentialsStored and verifies once when credentials are present at boot', async () => {
    const h = setup()
    plant(h.store, 'AK', 'SK')
    h.reconcile()

    // stored flipped true; verify fired exactly once; hint not yet recorded.
    expect(h.mirror.stored).toBe(true)
    expect(h.verify.calls()).toBe(1)
    expect(h.mirror.hint).toBeNull()

    h.verify.resolve('hw026763134')
    await Promise.resolve()

    expect(h.mirror.hint).toBe('hw026763134')
    // No second verify for the same material on a later tick.
    h.reconcile()
    expect(h.verify.calls()).toBe(1)
  })

  it('records nothing when the store is empty at boot', () => {
    const h = setup()
    h.reconcile()
    expect(h.ops).toHaveLength(0)
    expect(h.verify.calls()).toBe(0)
  })

  it('picks up credentials written after boot on a later tick (regresses D1)', async () => {
    const h = setup()
    h.reconcile()
    expect(h.verify.calls()).toBe(0)

    // The env's sync-hw-creds writes the keyring after boot.
    plant(h.store, 'AK', 'SK')
    h.reconcile()

    expect(h.mirror.stored).toBe(true)
    expect(h.verify.calls()).toBe(1)
    h.verify.resolve('account')
    await Promise.resolve()
    expect(h.mirror.hint).toBe('account')
  })

  it('resets stored and hint when the store is emptied on a later tick', async () => {
    const h = setup()
    plant(h.store, 'AK', 'SK')
    h.reconcile()
    h.verify.resolve('account')
    await Promise.resolve()
    expect(h.mirror).toEqual({ stored: true, hint: 'account' })

    h.store.delete(ACCOUNTS.accessKey)
    h.store.delete(ACCOUNTS.secretKey)
    h.reconcile()

    expect(h.mirror).toEqual({ stored: false, hint: null })
    expect(flat(h.ops)).toContain('unset:accessKeyIdHint')
  })
})

describe('reconcile — fingerprint throttle and rotation', () => {
  it('does not retry the same material after a verify failure, but retries once it changes', async () => {
    const h = setup()
    plant(h.store, 'AK', 'SK')
    h.reconcile()
    expect(h.verify.calls()).toBe(1)
    h.verify.reject(new Error('401'))
    await Promise.resolve()

    // Same material on later ticks: no retry.
    h.reconcile()
    h.reconcile()
    expect(h.verify.calls()).toBe(1)
    expect(h.mirror.hint).toBeNull()

    // Material changes (rotation): retry once.
    h.store.set(ACCOUNTS.secretKey, 'SK2')
    h.reconcile()
    expect(h.verify.calls()).toBe(2)
  })

  it('refreshes the account name when a stored credential is rotated (regresses the frozen-hint race)', async () => {
    const h = setup()
    plant(h.store, 'AK', 'SK')
    h.reconcile()
    h.verify.resolve('old-account')
    await Promise.resolve()
    expect(h.mirror.hint).toBe('old-account')

    // A rotation changes the material; the hint must update, not stay frozen.
    h.store.set(ACCOUNTS.secretKey, 'SK2')
    h.reconcile()
    expect(h.verify.calls()).toBe(2)
    h.verify.resolve('new-account')
    await Promise.resolve()
    expect(h.mirror.hint).toBe('new-account')
  })
})

describe('reconcile — clear vs in-flight verify race', () => {
  it('does not record a hint for credentials that were cleared while a verify was in flight', async () => {
    const h = setup()
    plant(h.store, 'AK', 'SK')
    h.reconcile()
    expect(h.verify.calls()).toBe(1)

    // The clear route wipes the store and drops the verify baseline.
    h.store.delete(ACCOUNTS.accessKey)
    h.store.delete(ACCOUNTS.secretKey)
    h.resetVerifyBaseline()
    h.reconcile()
    expect(h.mirror).toEqual({ stored: false, hint: null })

    // The in-flight verify resolves late. Its .then re-checks the store: the
    // material is gone, so no hint is written.
    h.verify.resolve('ghost-account')
    await Promise.resolve()
    await Promise.resolve()
    expect(h.mirror.hint).toBeNull()
  })

  it('does not record a hint when the material was rotated mid-verify', async () => {
    const h = setup()
    plant(h.store, 'AK', 'SK')
    h.reconcile()

    // Rotate the secret while the first verify is still in flight.
    h.store.set(ACCOUNTS.secretKey, 'SK2')
    h.reconcile() // fires a second verify against the new material

    // The first verify resolves with the old account name; its material no
    // longer matches the store, so it is discarded.
    h.verify.resolve('old-account')
    await Promise.resolve()
    expect(h.mirror.hint).toBeNull()

    // The second verify resolves with the new account name; its material still
    // matches, so it is recorded.
    h.verify.resolve('new-account')
    await Promise.resolve()
    expect(h.mirror.hint).toBe('new-account')
  })
})
