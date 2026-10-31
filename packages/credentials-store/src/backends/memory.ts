/**
 * In-memory backend — the volatile last-resort credential store.
 *
 * Used when the OS keyring is unavailable (no secret service, keychain
 * locked, headless box without D-Bus). Entries live in a process-scoped
 * `Map` and are lost when the process exits — durable enough for a single
 * DSH session, not for persistence.
 *
 * Callers never select this directly; {@link createCredentialsStore} falls
 * back to it when {@link KeyringBackend} cannot initialize.
 *
 * ## Why the shared instance is not this class's business
 *
 * Each plugin that stores credentials calls `createCredentialsStore()` for
 * itself — four of them — and every call constructs a fresh backend. That is
 * harmless for the keyring and the encrypted file, which are process-external
 * and therefore shared by construction, but a private `Map` is not: without
 * the sharing below, the plugin that saved a credential and the plugin that
 * read it would be looking at different maps, and the second would report
 * "not authenticated" on a machine where the person had just authenticated.
 *
 * The sharing lives in {@link sharedMemoryBackend} rather than in this class
 * so that `new MemoryBackend()` keeps producing an independent store. Tests
 * rely on that — a spec constructing one expects it to start empty, and a
 * singleton class would leak state between spec files.
 */

import type { CredentialsStore, CredentialsStoreConfig } from '../index.ts'

/** Process-scoped {@link CredentialsStore}; entries vanish on exit. */
export class MemoryBackend implements CredentialsStore {
  private readonly entries = new Map<string, string>()

  constructor(_config: CredentialsStoreConfig = {}) {
    // Service name is accepted for API symmetry with KeyringBackend but not
    // used: the in-process Map is keyed by account alone.
  }

  get(account: string): string | undefined {
    return this.entries.get(account)
  }

  set(account: string, value: string): void {
    if (value.length === 0) throw new Error('credential value must be non-empty')
    this.entries.set(account, value)
  }

  delete(account: string): void {
    this.entries.delete(account)
  }

  has(account: string): boolean {
    return this.entries.has(account)
  }
}

/**
 * The one memory backend the factory hands to every caller in this process.
 *
 * ## Why a module-level instance and not a class singleton
 *
 * `createCredentialsStore()` is called once per plugin — four of them — and
 * the memory backend is the only one of the three that is not shared by
 * construction. The keyring is a daemon and the encrypted file is a path, so
 * two callers reaching either are reading the same bytes; two `Map`s are not.
 * Without this, a machine with no keyring would have one plugin storing a
 * credential and another unable to see it.
 *
 * Held here rather than on the class so `new MemoryBackend()` stays
 * independent, which the specs depend on.
 *
 * ## Why the lazily-created shape
 *
 * The instance is created on first use rather than at module load, so
 * importing this module has no effect a test has to account for — the specs
 * that swap the keyring module in and out must not leave a populated store
 * behind.
 *
 * @param config - forwarded on first construction only; later callers reuse
 *   the instance, since the memory backend keeps nothing config decides.
 * @returns the shared backend.
 */
let shared: MemoryBackend | undefined

export function sharedMemoryBackend(config: CredentialsStoreConfig = {}): MemoryBackend {
  shared ??= new MemoryBackend(config)
  return shared
}

/**
 * Drop the shared instance.
 *
 * For tests, which need each case to start from an empty store. Not called in
 * production: discarding the instance would discard every credential in it.
 */
export function __resetSharedMemoryBackend(): void {
  shared = undefined
}
