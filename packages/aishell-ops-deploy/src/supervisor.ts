/**
 * Supervise the MCP server connection: one live client, revived on demand.
 *
 * The original shape — one `CredentialClient` built at startup, one
 * `connect()` whose failure is logged and forgotten — had a failure mode the
 * field made permanent: the spawn fails once (no npx, engines unmet, a slow
 * cold start), every later `permission` route read answers "not connected",
 * and the switch stays grey for the rest of the process's life. Nothing
 * retried, because nothing had a reason to: the connection was a value, not
 * a managed resource.
 *
 * This module makes it one. `acquire()` is the single way anything touches
 * the client: it returns the live client, or — when the connection is dead —
 * tries to build and connect a fresh one, single-flighted so a UI poll and a
 * background retry never race to spawn two servers. Failure is contained: a
 * short cooldown keeps a broken machine from being hammered, and the caller
 * gets `undefined` plus the failure already logged by the supervisor.
 *
 * Startup additionally arms a small background retry series (5s/15s/45s), so
 * a transient first failure — the cold-start download window, a resource
 * race with the preinstaller — heals itself without anyone opening the UI.
 * After the series is spent, revival is lazy only: the next route request is
 * the trigger, which is both sufficient (a person looking at the switch *is*
 * the retry signal) and idle-safe.
 *
 * Every successful (re)connection runs the caller's `onConnected` hook — the
 * plugin re-syncs tools and re-reads the permission mode there, so a revived
 * connection restores the full surface, not just the route.
 *
 * ## Disposal order (desktop review R2)
 *
 * `dispose()` closes the live client before the host tears down, so the
 * server child's stdin pipe ends and the process exits rather than lingering
 * past the app. The retry timer is cancelled first, so a retry scheduled
 * during shutdown cannot spawn a fresh server into a dying host.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/supervisor
 */

import type { Client } from '@modelcontextprotocol/client'
import type { CredentialClient } from './client.ts'

/** Builds a fresh, unconnected client (the plugin injects its configured one). */
export type ClientFactory = () => CredentialClient

/** What the supervisor needs to log and to restore state on (re)connect. */
export interface SupervisorDeps {
  /** Warn with the launch command on connect failure; info on (re)connect. */
  readonly log: {
    readonly info: (message: string) => void
    readonly warn: (message: string) => void
  }
  /**
   * The full launch command for failure messages — command + args + the env
   * keys that matter. A bare "spawn failed" was exactly the un-diagnosable
   * warning the field report complained about.
   */
  readonly launchDescription: string
  /**
   * Runs after every successful (re)connection: the plugin re-syncs tools and
   * re-reads the permission mode. Receives the proxy client the route and
   * tool registrations should use. Failures here are logged, not thrown — a
   * state restore that fails must not take the connection down with it.
   */
  readonly onConnected: (client: Client) => Promise<void>
  /** Builds a fresh client per connection attempt. */
  readonly createClient: ClientFactory
  /**
   * Background retry delays after the initial connect fails; default
   * `[5_000, 15_000, 45_000]`. Consumed once per process — the series is for
   * startup transients, not a permanent poll.
   */
  readonly retryDelays?: readonly number[]
  /** Cooldown before a failed revive may be retried; default 10s. */
  readonly reviveCooldownMs?: number
}

/** One supervised MCP connection. */
export class ConnectionSupervisor {
  private readonly deps: SupervisorDeps
  private readonly retryDelays: readonly number[]
  private readonly cooldownMs: number

  private client: CredentialClient | undefined
  /** Set while a revive is in flight; callers share its result. */
  private reviving: Promise<CredentialClient | undefined> | undefined
  /** Retry attempts already consumed from `retryDelays`. */
  private retriesUsed = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private cooldownUntil = 0
  private disposed = false

  constructor(deps: SupervisorDeps) {
    this.deps = deps
    this.retryDelays = deps.retryDelays ?? [5_000, 15_000, 45_000]
    this.cooldownMs = deps.reviveCooldownMs ?? 10_000
  }

  /**
   * The live client, or `undefined` when the connection is down.
   *
   * Synchronous by design: the prompt-context mode snapshot and any
   * already-registered tool closures read it without a round trip.
   */
  currentClient(): Client | undefined {
    return this.client?.client
  }

  /**
   * The live client, reviving the connection when it is down.
   *
   * Single-flighted: concurrent callers (a route request, a background
   * retry) share one revive attempt. A recent failure short-circuits to
   * `undefined` for the cooldown window — the UI polls, and a poll loop
   * must not become a spawn loop.
   *
   * @returns the live client, or `undefined` when revival was not attempted
   *          (cooldown, disposed) or failed.
   */
  async acquire(): Promise<Client | undefined> {
    if (this.disposed) return undefined
    if (this.client !== undefined) return this.client.client
    if (this.reviving !== undefined) return (await this.reviving)?.client
    if (Date.now() < this.cooldownUntil) return undefined

    this.reviving = this.revive()
    try {
      return (await this.reviving)?.client
    } finally {
      this.reviving = undefined
    }
  }

  /**
   * Start the supervised connection with the background retry series armed.
   *
   * The first attempt is the same path as any revive; the retry series only
   * exists for the startup window. Never throws — activation must survive a
   * dead server (the plugin's own contract).
   */
  async start(): Promise<void> {
    await this.acquire()
    if (this.client === undefined) this.armNextRetry()
  }

  /**
   * Tear down: cancel the retry timer, close the live connection.
   *
   * The transport's `close()` ends the child's stdin and reaps the process,
   * so the server exits before the host does.
   */
  dispose(): void {
    this.disposed = true
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const client = this.client
    this.client = undefined
    void client?.close()
  }

  /** One revive attempt: build, connect, restore state — or log and cool down. */
  private async revive(): Promise<CredentialClient | undefined> {
    const client = this.deps.createClient()
    // A closed connection clears the live slot — the server process died (or
    // was closed), and every later `acquire()` must treat that as "revive",
    // not "still connected". `dispose()`'s own close lands here too; the
    // disposed flag keeps that one terminal.
    client.onClosed(() => {
      if (this.disposed) return
      if (this.client !== client) return
      this.client = undefined
      this.deps.log.warn('MCP server connection closed; will reconnect on the next request')
    })
    try {
      await client.connect()
    } catch (error) {
      this.cooldownUntil = Date.now() + this.cooldownMs
      this.deps.log.warn(
        `MCP server connection failed (launch command: ${this.deps.launchDescription}): `
        + `${error instanceof Error ? error.message : String(error)}`,
      )
      // The background series takes over from here when one is still armed;
      // a failed revive through `acquire()` has consumed its caller's chance,
      // and the cooldown keeps the next one honest.
      return undefined
    }
    // `connect()` is the long await, and `dispose()` can land inside it. At
    // that moment `this.client` is still undefined (this assignment has not
    // run), so dispose's own `close()` is a no-op and the supervisor is
    // marked disposed with nothing to reap. Adopting the connection here
    // would leave the child process running under no owner: the plugin is
    // gone, so nothing will ever close it. Reap it instead and decline.
    if (this.disposed) {
      await client.close()
      return undefined
    }
    this.client = client
    this.cooldownUntil = 0
    this.deps.log.info(`MCP server connected (launch command: ${this.deps.launchDescription})`)
    try {
      await this.deps.onConnected(client.client)
    } catch (error) {
      // State restore failed; the connection itself is up and usable. The
      // routes will serve; tools/mode may be stale until the next revive.
      this.deps.log.warn(`Post-connect state restore failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return client
  }

  /** Arm the next background retry, if the series has one left. */
  private armNextRetry(): void {
    if (this.disposed || this.retriesUsed >= this.retryDelays.length) return
    const delay = this.retryDelays[this.retriesUsed]
    this.retriesUsed += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void (async () => {
        await this.acquire()
        if (this.client === undefined) this.armNextRetry()
      })()
    }, delay)
  }
}
