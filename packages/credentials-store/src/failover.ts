/**
 * Write-failover wrapper — covers the failure class the construction-time
 * probe chain cannot see.
 *
 * {@link createCredentialsStore} picks a backend by probing at construction
 * time, but the highest-priority backend (the OS keyring) can pass that probe
 * and still reject every real write: a locked GNOME keyring collection reads
 * as `null` (the probe's getPassword does not throw) while setPassword fails.
 * Measured on an isolated D-Bus session:
 *
 * - locked collection, no default alias — read 5 ms → null; write 5 ms →
 *   "Couldn't access platform storage: Secret Service: no result found"
 * - locked collection, default alias set (the real-desktop shape) — read
 *   still null; write blocks on the system unlock prompter and rejects with
 *   "Secret Service: unlock prompt was dismissed" when canceled
 *
 * So the write path needs its own fallback chain, and it must be sticky: a
 * locked keyring fails every write, so retrying it per call would surface the
 * same error (or the same prompt) once per account a save writes. After the
 * first failed primary write, all four operations route to the fallback for
 * the rest of the process. Deletes trip the same failover: a locked
 * collection rejects them with the same error, and the save route (delete
 * old set → write new set) deletes first — without this, a locked keyring
 * would fail the save before the write failover ever engages.
 *
 * Reads before any failure are read-through: the keyring answers first and a
 * miss falls to the fallback, so a credential stored through a previous
 * session's failover stays visible instead of reading as absent. A
 * successful keyring write purges that account's fallback copy, so a later
 * keyring miss can never resurface a value staler than the keyring's own.
 */

import type { CredentialsStore } from './index.ts'

/** Options for {@link FailoverStore}. */
export interface FailoverStoreOptions {
  /**
   * Builds the store that takes over when the primary fails a write. Called
   * at most once, lazily, on first need — a read-through miss or the first
   * failed write — so a healthy keyring never pays for constructing it.
   * Must not throw: the factory's closure ends in MemoryBackend.
   */
  readonly createFallback: () => CredentialsStore
}

/**
 * A {@link CredentialsStore} that delegates to a primary until the primary
 * fails a write, then fails over — permanently for the process — to a
 * fallback supplied by {@link FailoverStoreOptions.createFallback}.
 *
 * Constructed by {@link createCredentialsStore} around a KeyringBackend whose
 * construction probe passed; not meant for direct use by upper layers.
 */
export class FailoverStore implements CredentialsStore {
  private readonly primary: CredentialsStore
  private readonly createFallback: () => CredentialsStore
  private fallback: CredentialsStore | undefined
  /** Set by the first failed primary write; routes everything thereafter. */
  private failedOver = false

  constructor(primary: CredentialsStore, options: FailoverStoreOptions) {
    this.primary = primary
    this.createFallback = options.createFallback
  }

  /** The lazily built fallback; constructed at most once per store. */
  private get fallbackStore(): CredentialsStore {
    if (this.fallback === undefined) this.fallback = this.createFallback()
    return this.fallback
  }

  get(account: string): string | undefined {
    if (this.failedOver) return this.fallbackStore.get(account)
    return this.primary.get(account) ?? this.fallbackStore.get(account)
  }

  has(account: string): boolean {
    if (this.failedOver) return this.fallbackStore.has(account)
    return this.primary.has(account) || this.fallbackStore.has(account)
  }

  set(account: string, value: string): void {
    if (value.length === 0) throw new Error('credential value must be non-empty')
    if (this.failedOver) {
      this.fallbackStore.set(account, value)
      return
    }
    try {
      this.primary.set(account, value)
    } catch (error: unknown) {
      // The primary answered its construction probe but cannot take writes
      // (locked collection, vanished secret service). Fail over — sticky,
      // so the remaining accounts of this save do not each hit the same
      // error (or the same unlock prompt) again — and put the value
      // somewhere durable.
      this.failedOver = true
      try {
        this.fallbackStore.set(account, value)
      } catch (fallbackError: unknown) {
        throw new Error(
          'credential write failed over, but the fallback store rejected it too: '
          + `${String(fallbackError)} (primary error: ${String(error)})`,
        )
      }
      return
    }
    // The keyring took the write. Drop any copy an earlier failed-over
    // session left in the fallback, so a later keyring miss cannot resurface
    // a stale value. Best-effort: failing this cleanup must not fail a save
    // that already succeeded.
    try {
      this.fallbackStore.delete(account)
    } catch {
      // Purge is best-effort only.
    }
  }

  delete(account: string): void {
    if (this.failedOver) {
      this.fallbackStore.delete(account)
      return
    }
    // Fallback first, best-effort: a clear must not leave the fallback copy
    // serving regardless of what the primary does.
    try {
      this.fallbackStore.delete(account)
    } catch {
      // Best-effort cleanup only.
    }
    try {
      this.primary.delete(account)
    } catch {
      // A locked collection fails deletes as well as writes ("no result
      // found" — wording KeyringBackend's absent-entry no-op filter does not
      // match), and the save route deletes before it writes, so this must
      // trip the same sticky failover a failed write would.
      this.failedOver = true
    }
  }
}
