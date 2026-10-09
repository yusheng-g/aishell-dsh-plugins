# @huaweidevtools/aishell-dsh-credentials-store

Credential storage abstraction for aishell DSH plugins. Upper layers call `createCredentialsStore()` and receive a `CredentialsStore` — they never learn which backend is serving. The factory probes backends in priority order and returns the first that answers.

This is a **tool library**, not a DSH plugin — no `dsh.client`, no `cordis.patch.yml`, no `apply`.

## Backends

| Priority | Backend | Durable? | Requirement |
|---|---|---|---|
| 1 | `KeyringBackend` | Yes (cross-process, survives reboot) | OS keyring reachable (macOS Keychain / Linux libsecret / Windows Credential Manager) |
| 2 | `FingerprintBackend` | Yes (same-machine, survives reboot) | `node-machine-id` can resolve a machine UUID |
| 3 | `MemoryBackend` | No (process-scoped) | None — always available, last resort |

When the OS keyring is unavailable (headless Linux without D-Bus, keychain locked, container), the factory falls back to the fingerprint backend — a machine-fingerprint-bound AES-256-GCM encrypted file at `~/.<service>/credentials.enc`. The encryption key is derived from the machine UUID via scrypt; the ciphertext is useless on a different machine. If the machine UUID is also unavailable, the factory falls back to the in-memory backend so a single DSH session still works.

## Usage

```typescript
import { createCredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'

const store = createCredentialsStore()          // probes keyring → fingerprint → memory
store.set('HW_ACCESS_KEY', 'LTAIxxxx')          // durable if keyring or fingerprint is up
const ak = store.get('HW_ACCESS_KEY')           // 'LTAIxxxx'
store.has('HW_ACCESS_KEY')                       // true
store.delete('HW_ACCESS_KEY')
```

A custom service name isolates entries from other applications sharing the same keyring:

```typescript
const store = createCredentialsStore({ service: 'my-app' })
```

## Security properties

- **No plaintext files**: nothing on disk is readable with `cat`.
- **OS-encrypted at rest**: Keychain (AES), libsecret (DPAPI/GNOME keyring), Credential Manager (DPAPI).
- **Machine-bound encryption (FingerprintBackend)**: AES-256-GCM with a scrypt-derived key from the machine UUID. The ciphertext is useless on a different machine; the key never touches disk.
- **Per-operation read**: no cache; a credential removed from the keyring is immediately absent on the next `get`.
- **Graceful degradation**: a missing keyring reads as empty, not as an error — the caller's auth flow fails the same way whether the credential is absent or the store is unreachable.

## Platform support (KeyringBackend)

| Platform | Backend | Requirement |
|---|---|---|
| macOS | Keychain | None (built in) |
| Linux | libsecret | `gnome-keyring` or `kwallet` running, plus `libsecret-1-dev` at build time |
| Windows | Credential Manager | None (built in) |

## License

Apache License 2.0. See [LICENSE](../../LICENSE).
