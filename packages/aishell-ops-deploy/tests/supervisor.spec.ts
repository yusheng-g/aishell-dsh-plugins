/**
 * The connection supervisor — the piece that ends "one failed spawn at
 * startup, grey switch forever".
 *
 * Properties under test:
 *
 *   1. `acquire()` returns the live client without touching anything.
 *   2. A failed revive cools down: an immediate second `acquire()` does not
 *      spawn again, one after the cooldown does.
 *   3. Concurrent `acquire()` calls share one revive (no double spawn).
 *   4. The startup retry series fires on schedule, stops when the series is
 *      spent, and stands down once a connection is up.
 *   5. `onConnected` restores state on every (re)connection; its failure is
 *      contained (the connection stays up).
 *   6. `dispose()` cancels pending retries and closes the live client.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { ConnectionSupervisor, type SupervisorDeps } from '../src/supervisor.ts'

/** Whether each spawned client's connect() succeeds; index per client. */
let connectResults: Array<boolean> = []
/** Clients the factory created, in order. */
let created: Array<{ connect: ReturnType<typeof vi.fn>, close: ReturnType<typeof vi.fn>, client: unknown }> = []
/** onConnected calls. */
let connectedCalls: unknown[] = []

function makeDeps(overrides: Partial<SupervisorDeps> = {}): SupervisorDeps {
  return {
    log: { info: vi.fn(), warn: vi.fn() },
    launchDescription: '/exec entry.js',
    createClient: () => {
      /** Closed-notification registered by the supervisor. */
      let closedNotify: (() => void) | undefined
      const client = {
        connect: vi.fn(async () => {
          if (!connectResults.shift()!) throw new Error('spawn failed')
        }),
        close: vi.fn(async () => {
          // Model the SDK: close() fires the registered onclose callback.
          closedNotify?.()
        }),
        onClosed: vi.fn((notify: () => void) => { closedNotify = notify }),
        client: { marker: true },
      }
      created.push(client)
      return client as never
    },
    onConnected: async (client: unknown) => { connectedCalls.push(client) },
    retryDelays: [100, 300, 600],
    reviveCooldownMs: 50,
    ...overrides,
  }
}

/** Kill the live client the way a dead server process would: fire onclose. */
function killLive(index: number): void {
  // The supervisor registered its callback through onClosed; the mock stores
  // it, and close() fires it — so closing the client models the death.
  const client = created[index]
  if (client === undefined) throw new Error(`no client created at index ${index}`)
  client.close()
}

beforeEach(() => {
  connectResults = []
  created = []
  connectedCalls = []
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('acquire', () => {
  it('builds and connects a client when none is live', async () => {
    connectResults = [true]
    const supervisor = new ConnectionSupervisor(makeDeps())

    const client = await supervisor.acquire()

    expect(client).toEqual({ marker: true })
    expect(created).toHaveLength(1)
    expect(connectedCalls).toHaveLength(1)
  })

  it('returns the live client without a new spawn', async () => {
    connectResults = [true]
    const supervisor = new ConnectionSupervisor(makeDeps())
    await supervisor.acquire()

    await supervisor.acquire()

    expect(created).toHaveLength(1)
  })

  it('shares one revive across concurrent callers', async () => {
    connectResults = [true]
    const supervisor = new ConnectionSupervisor(makeDeps())

    const [a, b, c] = await Promise.all([
      supervisor.acquire(), supervisor.acquire(), supervisor.acquire(),
    ])

    expect(created).toHaveLength(1)
    expect(a).toEqual(b)
    expect(b).toEqual(c)
  })

  it('cools down after a failure before the next revive attempt', async () => {
    connectResults = [false, true]
    const supervisor = new ConnectionSupervisor(makeDeps())

    const first = await supervisor.acquire()
    expect(first).toBeUndefined()
    expect(created).toHaveLength(1)

    // Within the cooldown: no spawn, still undefined.
    const immediate = await supervisor.acquire()
    expect(immediate).toBeUndefined()
    expect(created).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(50)
    const second = await supervisor.acquire()
    expect(second).toEqual({ marker: true })
    expect(created).toHaveLength(2)
  })

  it('revives after the live server process dies', async () => {
    // THE field failure: a server that dies left the switch grey forever,
    // because nothing noticed the death. The supervisor must notice (the
    // client's closed notification) and treat the next acquire as a revive.
    connectResults = [true, true]
    const supervisor = new ConnectionSupervisor(makeDeps())
    await supervisor.acquire()
    expect(created).toHaveLength(1)

    // The server process dies: the transport fires its close callback.
    killLive(0)

    const revived = await supervisor.acquire()
    expect(revived).toEqual({ marker: true })
    expect(created).toHaveLength(2)
    expect(connectedCalls).toHaveLength(2)
  })

  it('a dead server is reported, then the next request revives', async () => {
    connectResults = [true, true]
    const deps = makeDeps()
    const supervisor = new ConnectionSupervisor(deps)
    await supervisor.acquire()

    killLive(0)

    expect(deps.log.warn).toHaveBeenCalledWith(expect.stringContaining('connection closed'))
    // The stale live client is gone: currentClient reflects the death.
    expect(supervisor.currentClient()).toBeUndefined()
  })
})

describe('the startup retry series', () => {
  it('retries on schedule until the series is spent', async () => {
    connectResults = [false, false, false, false]
    const deps = makeDeps()
    const supervisor = new ConnectionSupervisor(deps)

    await supervisor.start()
    expect(created).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(100)
    expect(created).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(300)
    expect(created).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(600)
    expect(created).toHaveLength(4)

    // Series spent: nothing further fires.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(created).toHaveLength(4)
    expect(deps.log.warn).toHaveBeenCalledTimes(4)
  })

  it('stands down once a retry connects', async () => {
    connectResults = [false, true]
    const deps = makeDeps()
    const supervisor = new ConnectionSupervisor(deps)

    await supervisor.start()
    await vi.advanceTimersByTimeAsync(100)

    expect(created).toHaveLength(2)
    expect(connectedCalls).toHaveLength(1)

    // The remaining delays never fire.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(created).toHaveLength(2)
  })

  it('warns with the launch command on every failure', async () => {
    connectResults = [false]
    const deps = makeDeps()
    const supervisor = new ConnectionSupervisor(deps)

    await supervisor.start()

    expect(deps.log.warn).toHaveBeenCalledWith(expect.stringContaining('/exec entry.js'))
    expect(deps.log.warn).toHaveBeenCalledWith(expect.stringContaining('spawn failed'))
  })
})

describe('onConnected and dispose', () => {
  it('keeps the connection up when state restore fails', async () => {
    connectResults = [true]
    const deps = makeDeps({
      onConnected: async () => { throw new Error('sync failed') },
    })
    const supervisor = new ConnectionSupervisor(deps)

    const client = await supervisor.acquire()

    expect(client).toEqual({ marker: true })
    expect(deps.log.warn).toHaveBeenCalledWith(expect.stringContaining('sync failed'))
  })

  it('dispose cancels pending retries and closes the live client', async () => {
    connectResults = [false]
    const supervisor = new ConnectionSupervisor(makeDeps())
    await supervisor.start()

    supervisor.dispose()

    // The armed 100ms retry must not fire.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(created).toHaveLength(1)
    // A disposed supervisor answers nothing.
    await expect(supervisor.acquire()).resolves.toBeUndefined()
  })

  it('dispose closes the live client (R2: before the host tears down)', async () => {
    connectResults = [true]
    const supervisor = new ConnectionSupervisor(makeDeps())
    await supervisor.acquire()

    supervisor.dispose()

    expect(created[0]?.close).toHaveBeenCalledTimes(1)
    // The close fired the SDK's closed callback; the disposed flag kept it
    // terminal (no "connection dropped" warning for an orderly teardown).
    expect(supervisor.currentClient()).toBeUndefined()
  })

  it('a dispose during an in-flight revive still closes the client it connected', async () => {
    // The window: `acquire()` passes its `disposed` check, then `revive()`
    // awaits `client.connect()` — and dispose lands before that resolves.
    // At dispose time `this.client` is still undefined (revive assigns it
    // only after the await), so `dispose()`'s own `close()` is a no-op on
    // nothing. If revive then assigns and logs success, the child process
    // stays alive with no owner: the plugin is gone, nothing holds a
    // reference, and the close that would reap it never comes.
    let releaseConnect: (() => void) | undefined
    const deps = makeDeps({
      createClient: () => {
        /** Closed-notification registered by the supervisor. */
        let closedNotify: (() => void) | undefined
        const client = {
          connect: vi.fn(() => new Promise<void>((resolve) => {
            // Hold the connection open until the spec releases it.
            releaseConnect = resolve
          })),
          close: vi.fn(async () => { closedNotify?.() }),
          onClosed: vi.fn((notify: () => void) => { closedNotify = notify }),
          client: { marker: true },
        }
        created.push(client)
        return client as never
      },
    })
    const supervisor = new ConnectionSupervisor(deps)

    const reviving = supervisor.acquire()
    // Let revive reach its `await client.connect()`.
    await vi.advanceTimersByTimeAsync(0)
    expect(releaseConnect).toBeDefined()

    supervisor.dispose()
    releaseConnect!()
    await reviving

    // The connected client must not be left running: either revive declined
    // to adopt it (and closed it), or it never became the live client.
    expect(supervisor.currentClient()).toBeUndefined()
    expect(created[0]?.close).toHaveBeenCalled()
  })
})
