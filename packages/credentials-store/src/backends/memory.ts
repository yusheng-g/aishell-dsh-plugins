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
 */

import type { CredentialsStore, CredentialsStoreConfig } from '../index.ts'

/** Process-scoped {@link CredentialsStore}; entries vanish on exit. */
export class MemoryBackend implements CredentialsStore {
  private readonly entries = new Map<string, string>()

  constructor(_config: CredentialsStoreConfig = {}) {
    // Service name is accepted for API symmetry with KeyringBackend but not
    // used: the in-process Map is keyed by account alone, and the factory
    // guarantees only one MemoryBackend is live per credential concern.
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
