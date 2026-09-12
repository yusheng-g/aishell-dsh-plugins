/**
 * OS-keyring backend — the durable, cross-process credential store.
 *
 * Wraps `@napi-rs/keyring` (macOS Keychain / Linux libsecret / Windows
 * Credential Manager). Values persist across process restarts and reboots
 * because the OS owns the store.
 *
 * Native keyring errors (e.g. no D-Bus secret service running on Linux) are
 * caught: `get`/`has` return `undefined`/`false` so callers degrade
 * gracefully; `set`/`delete` throw a descriptive error so the caller knows
 * the store is unavailable.
 */

import { Entry } from '@napi-rs/keyring'
import type { CredentialsStore, CredentialsStoreConfig } from '../index.ts'

/**
 * OS-keyring {@link CredentialsStore}. Constructed with a shared service name;
 * every entry is stored under `new Entry(service, account)`.
 *
 * Construction probes the keyring once — if the native module cannot reach a
 * secret service it throws, and {@link createCredentialsStore} falls back to
 * {@link MemoryBackend}.
 */
export class KeyringBackend implements CredentialsStore {
  private readonly serviceName: string

  constructor(config: CredentialsStoreConfig = {}) {
    this.serviceName = config.service ?? 'aishell-dsh'
    // Probe: a getPassword on a throwaway account exercises the native path.
    // If the secret service is absent this throws (D-Bus error, etc.), which
    // the factory catches to fall back to the memory backend.
    new Entry(this.serviceName, '__probe__').getPassword()
  }

  get(account: string): string | undefined {
    try {
      const value = new Entry(this.serviceName, account).getPassword()
      return value ?? undefined
    } catch {
      return undefined
    }
  }

  set(account: string, value: string): void {
    if (value.length === 0) throw new Error('credential value must be non-empty')
    new Entry(this.serviceName, account).setPassword(value)
  }

  delete(account: string): void {
    try {
      new Entry(this.serviceName, account).deletePassword()
    } catch (error: unknown) {
      // deletePassword on an absent entry may throw on some backends;
      // treat that as a no-op rather than an error.
      if (!String(error).includes('not found') && !String(error).includes('no entry')) {
        throw error
      }
    }
  }

  has(account: string): boolean {
    try {
      return new Entry(this.serviceName, account).getPassword() !== null
    } catch {
      return false
    }
  }
}
