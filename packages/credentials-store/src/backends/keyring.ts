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

import { createRequire } from 'node:module'
import type { CredentialsStore, CredentialsStoreConfig } from '../index.ts'

// Lazily resolved so a missing native binding (the known @napi-rs optional-deps
// bug, or a platform with no prebuilt binary) throws inside the constructor
// probe — where createCredentialsStore's try/catch catches it and falls back
// to FingerprintBackend — instead of crashing at module-load time.
const require = createRequire(import.meta.url)
type KeyringEntry = {
  getPassword: () => string | null
  setPassword: (value: string) => void
  deletePassword: () => void
}
type KeyringModule = { Entry: new (service: string, account: string) => KeyringEntry }
let keyringModule: KeyringModule | undefined

/** @internal Test hook: inject a mock keyring module (vi.mock cannot intercept createRequire). */
export function __setKeyringModule(mock: KeyringModule | undefined): void {
  keyringModule = mock
}

function loadKeyring(): KeyringModule {
  if (keyringModule === undefined) keyringModule = require('@napi-rs/keyring') as KeyringModule
  return keyringModule
}

/**
 * OS-keyring {@link CredentialsStore}. Constructed with a shared service name;
 * every entry is stored under `new Entry(service, account)`.
 *
 * Construction probes the keyring once — if the native module cannot be loaded
 * (no prebuilt binding for this platform) or cannot reach a secret service it
 * throws, and {@link createCredentialsStore} falls back to the next backend.
 */
export class KeyringBackend implements CredentialsStore {
  private readonly serviceName: string
  private readonly Entry: new (service: string, account: string) => KeyringEntry

  constructor(config: CredentialsStoreConfig = {}) {
    this.serviceName = config.service ?? 'aishell-dsh'
    this.Entry = loadKeyring().Entry
    // Probe: a getPassword on a throwaway account exercises the native path.
    // If the secret service is absent this throws (D-Bus error, etc.), which
    // the factory catches to fall back to the fingerprint backend.
    new this.Entry(this.serviceName, '__probe__').getPassword()
  }

  get(account: string): string | undefined {
    try {
      const value = new this.Entry(this.serviceName, account).getPassword()
      return value ?? undefined
    } catch {
      return undefined
    }
  }

  set(account: string, value: string): void {
    if (value.length === 0) throw new Error('credential value must be non-empty')
    new this.Entry(this.serviceName, account).setPassword(value)
  }

  delete(account: string): void {
    try {
      new this.Entry(this.serviceName, account).deletePassword()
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
      return new this.Entry(this.serviceName, account).getPassword() !== null
    } catch {
      return false
    }
  }
}
