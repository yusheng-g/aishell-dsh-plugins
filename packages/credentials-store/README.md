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

## Write failover

The construction probe can only detect a keyring that cannot be *read*. A GNOME login keyring whose collection is locked passes the probe — reads answer `null` rather than throwing — and then rejects every write (`Secret Service: no result found`, or a system unlock prompt that blocks until dismissed). So a keyring that passes the probe is wrapped in a `FailoverStore`, which covers the write side:

- The first failed `set`/`delete` fails over, **stickily**, to the fingerprint backend for the life of that store instance. Sticky because a locked collection fails every write; retrying per call would surface the same error — or the same unlock prompt — once per account a save writes. `delete` trips it too, because the save route deletes the old set before writing the new one.
- **Which copy wins.** A locked collection reports `null` for entries that really exist, so its copy can be arbitrarily stale; once it unlocks, that copy would otherwise outrank the value saved in the meantime — resurrecting a credential the user had rotated or cleared. The two backends cannot be compared by recency, so the fallback is authoritative for any account it has an opinion about: a value there wins (it got there by a failover write, which is newer by definition), a tombstone there means deleted, and otherwise the keyring answers. A failed-over clear writes a tombstone because it has no value to shadow the keyring's copy with.
- A successful keyring write or delete clears the fallback value *and* the tombstone, handing authority back to the keyring — a leftover tombstone would make a good keyring credential read as absent.
- Reads before any failure fall through to the fallback after a keyring miss, so a credential stored by a previous session's failover stays visible.

The record lives in the fallback backend — the encrypted file in practice — so it survives the restart the failure mode requires: the keyring is locked *now*, and the read that would resurrect the credential happens in a later session, after it has unlocked. On a machine whose keyring has never failed the fallback has written nothing, and each read pays a sub-millisecond check against an absent file.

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
