/**
 * Credential storage abstraction for aishell DSH plugins.
 *
 * Upper layers (aishell-llm's adapter, aishell-credentials' host half)
 * call {@link createCredentialsStore} and get a {@link CredentialsStore} —
 * they never learn which backend is serving. The factory probes backends in
 * priority order (OS keyring first, process memory last) and returns the
 * first that answers. New backends (fingerprint + encrypted file, etc.) slot
 * into the chain without touching callers. A keyring that answers the probe
 * but later rejects writes fails over to the next backend on first failure.
 *
 * This is a tool library, not a DSH plugin — no `dsh.client`, no
 * `cordis.patch.yml`, no `apply`. DSH's own `ctx.credentials` is untouched;
 * user-configured models and `.credentials.yaml` keep working.
 *
 * @module @huaweidevtools/aishell-dsh-credentials-store
 */

import { KeyringBackend } from './backends/keyring.ts'
import { FingerprintBackend } from './backends/fingerprint.ts'
import { MemoryBackend } from './backends/memory.ts'
import { FailoverStore } from './failover.ts'

/** Options shared by every backend / the factory. */
export interface CredentialsStoreConfig {
  /**
   * Backend-scoped identity. For the OS-keyring backend this is the keyring
   * service name; every entry is stored under `new Entry(service, account)`.
   * Defaults to `'aishell-dsh'`.
   */
  readonly service?: string
  /**
   * Explicit directory for the fingerprint encrypted-file backend. When set,
   * overrides the default `$DSH_HOME/credentials` resolution. Callers rarely
   * need this — the host's `DSH_HOME` already places credentials alongside
   * its other data.
   */
  readonly credentialsDir?: string
}

/**
 * Read/write a named credential. Backends are synchronous and per-call — no
 * cache, so a credential changed from outside is visible on the next `get`.
 * Absent credentials read as `undefined` / `has === false`; a backend that
 * cannot serve (e.g. no D-Bus secret service) degrades the same way rather
 * than throwing on read.
 */
export interface CredentialsStore {
  /** Read one credential; `undefined` when absent or backend unavailable. */
  get(account: string): string | undefined
  /** Store one credential. Rejects an empty value; throws on backend errors. */
  set(account: string, value: string): void
  /** Remove one credential; absent is a no-op. Throws on backend errors. */
  delete(account: string): void
  /** Whether a credential is currently stored; `false` when absent or backend unavailable. */
  has(account: string): boolean
}

/**
 * Probe backends in priority order and return the first that answers.
 *
 * Priority: OS keyring (durable, cross-process) → machine-fingerprint
 * encrypted file (durable, same-machine) → process memory (volatile,
 * last resort). A backend that cannot initialize — no D-Bus secret service
 * on a headless Linux box, keychain locked, etc. — is skipped, not fatal.
 *
 * A keyring that passes the construction probe but is later found unwritable
 * (GNOME login keyring locked: reads come back null, writes fail — the probe
 * cannot see this) is wrapped in a {@link FailoverStore}: its first failed
 * write fails the whole process over to the fingerprint backend, so saving
 * credentials works instead of erroring. The wrapper also records which
 * accounts the keyring must not answer for, so a credential saved while the
 * collection was locked is not shadowed by the keyring's stale copy once it
 * unlocks.
 *
 * @param config - optional service name override.
 * @returns the highest-priority backend that could initialize.
 */
export function createCredentialsStore(config: CredentialsStoreConfig = {}): CredentialsStore {
  const keyring: CredentialsStore | undefined = (() => {
    try {
      return new KeyringBackend(config)
    } catch {
      // OS keyring unavailable — try the fingerprint file backend.
      return undefined
    }
  })()
  if (keyring !== undefined) {
    // FingerprintBackend construction probes machine-id (deriveKey); if that
    // fails, MemoryBackend closes the chain — createFallback never throws.
    return new FailoverStore(keyring, { createFallback: () => createFallbackStore(config) })
  }
  return createFallbackStore(config)
}

/** Probe the durable-file and memory backends behind the keyring. */
function createFallbackStore(config: CredentialsStoreConfig): CredentialsStore {
  try {
    return new FingerprintBackend(config)
  } catch {
    // Machine fingerprint unavailable (no machine ID) — fall back to memory.
  }
  return new MemoryBackend(config)
}

export { KeyringBackend, __setKeyringModule } from './backends/keyring.ts'
export { FingerprintBackend } from './backends/fingerprint.ts'
export { MemoryBackend } from './backends/memory.ts'
export { FailoverStore } from './failover.ts'
