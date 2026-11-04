/**
 * The Huawei Cloud credential vocabulary every plugin in this set shares.
 *
 * ## Why this module exists
 *
 * This repo once read the same keyring entries from four places, each declaring
 * the account names itself and re-implementing "read AK and SK as a pair". The
 * account names are a *persistence* contract, so a divergence would not fail a
 * build — it would surface as one plugin working and another reporting "not
 * authenticated" on a machine where the person had stored exactly one pair, and
 * the cause would be invisible in the diff that introduced it.
 *
 * Everything now goes through this file.
 *
 * ## One entry, not three
 *
 * The store holds **one** record, `aishell-credential`, whose value is a single
 * JSON bundle encoded as base64:
 *
 * ```json
 * {
 *   "huaweicloud": { "access_key": "…", "secret_key": "…", "security_token": "…" },
 *   "aishell_e2b": { "api_key": "…", "expired_at": "…", "ak_fingerprint": "…" }
 * }
 * ```
 *
 * The earlier layout was three separate entries (`HW_ACCESS_KEY`,
 * `HW_SECRET_KEY`, `HW_SECURITY_TOKEN`). That had two problems this fixes:
 *
 *   - **A save was four operations.** Clear, then write AK, then SK, then
 *     token. Every backend is per-entry, so a failure between them left a
 *     half-set behind, and nothing rolled it back.
 *   - **A read was three reads.** A concurrent write landing between them could
 *     hand back a new AK with an old SK — a pair that passes "both present" and
 *     then fails at the gateway with 401, pointing nowhere near the cause.
 *
 * One entry makes a write one atomic operation and a read one consistent
 * snapshot.
 *
 * ## base64 is an encoding, not encryption
 *
 * It keeps the secret from sitting in a plaintext field a person or a log
 * prints while poking at the store. It is **not** a security boundary: anyone
 * who can read the entry can decode it. The actual protection is the backend —
 * the OS keyring, or AES-256-GCM in the file backend.
 *
 * ## Read-modify-write is not atomic across processes
 *
 * {@link updateCredentials} reads the bundle, applies a change and writes it
 * back. Two processes doing that concurrently can lose one of the changes. That
 * is accepted rather than solved: the only writer is a person via the
 * credential form, and both the e2b key and the AK/SK are refreshed by that
 * same person. A lost update would be corrected by the next save. Solving it
 * properly needs compare-and-swap, which the keyring API does not offer.
 *
 * @module @huaweidevtools/aishell-dsh-credentials-store/accounts
 */

import { createHash } from 'node:crypto'
import type { CredentialsStore } from './index.ts'
import type { SignCredentials } from './signer.ts'

/**
 * The one store entry holding every credential this repo manages.
 *
 * Part of the persistence contract: renaming it orphans every stored entry
 * while looking like a harmless constant change.
 */
export const CREDENTIAL_ACCOUNT = 'aishell-credential'

/**
 * Entries written by the earlier three-key layout, in the order they are read
 * during migration.
 *
 * Kept only so an existing install keeps working: see {@link readCredentials}.
 * New writes never touch these.
 */
export const LEGACY_ACCOUNTS = ['HW_ACCESS_KEY', 'HW_SECRET_KEY', 'HW_SECURITY_TOKEN'] as const

/**
 * The legacy entry holding an e2b API key on its own.
 *
 * Folded into the bundle by {@link readCredentials}. Kept as a constant because
 * the migration has to name it.
 */
export const LEGACY_E2B_ACCOUNT = 'AISHELL_E2B_API_KEY'

/** The Huawei Cloud pair, as the bundle stores it. Snake-case on disk. */
export interface HuaweiCloudSection {
  readonly access_key: string
  readonly secret_key: string
  readonly security_token?: string
}

/**
 * An e2b API key, as the bundle stores it.
 *
 * `ak_fingerprint` is not part of the key the gateway issued — it is a digest
 * of the AK that minted it, so a reader can tell whether the key still belongs
 * to the credentials in hand. Without it, an AK rotation would leave the old
 * key (and so the old tenant, with all its sandboxes) alive. It lives here
 * rather than only in the reader's memory because it has to survive a restart.
 */
export interface E2BSection {
  readonly api_key: string
  /** ISO 8601; `9999-12-31T23:59:59.000Z` when the key does not expire. */
  readonly expired_at: string
  /** {@link fingerprint} of the AK that minted this key, when known. */
  readonly ak_fingerprint?: string
}

/** The whole bundle. Either section may be absent. */
export interface CredentialBundle {
  readonly huaweicloud?: HuaweiCloudSection
  readonly aishell_e2b?: E2BSection
}

/**
 * Encode a bundle for storage.
 *
 * @param bundle - the bundle to store.
 * @returns base64 of its JSON form.
 */
export function encodeBundle(bundle: CredentialBundle): string {
  return Buffer.from(JSON.stringify(bundle), 'utf8').toString('base64')
}

/**
 * Decode a stored value.
 *
 * Anything unreadable reads as an empty bundle rather than throwing: a corrupt
 * entry should behave like "nothing stored" so the person is asked to
 * authenticate again, not so every tool call fails on a parse error.
 *
 * A value that is not base64 is tried as raw JSON first — that is what the
 * legacy e2b entry held, and migration reads it through here.
 *
 * @param raw - the stored string, if any.
 * @returns the decoded bundle; empty when nothing usable is there.
 */
export function decodeBundle(raw: string | undefined): CredentialBundle {
  if (raw === undefined || raw === '') return {}
  const text = decodeText(raw)
  if (text === undefined) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return {}
  }
  if (parsed === null || typeof parsed !== 'object') return {}
  const candidate = parsed as { huaweicloud?: unknown, aishell_e2b?: unknown }
  return {
    ...(isHuaweiCloudSection(candidate.huaweicloud)
      ? { huaweicloud: candidate.huaweicloud }
      : {}),
    ...(isE2BSection(candidate.aishell_e2b)
      ? { aishell_e2b: candidate.aishell_e2b }
      : {}),
  }
}

/** Decode base64, falling back to the raw string when it is already text. */
function decodeText(raw: string): string | undefined {
  try {
    const decoded = Buffer.from(raw, 'base64')
    // `Buffer.from` never throws on bad base64 — it drops the unusable tail. So
    // the round-trip check is what distinguishes real base64 from legacy JSON.
    if (decoded.toString('base64') === raw.replace(/\s/g, '')) {
      const text = decoded.toString('utf8')
      if (text.trimStart().startsWith('{')) return text
    }
  } catch {
    // Fall through to raw.
  }
  return raw.trimStart().startsWith('{') ? raw : undefined
}

/** Whether a decoded field is a usable Huawei Cloud section. */
function isHuaweiCloudSection(value: unknown): value is HuaweiCloudSection {
  if (value === null || typeof value !== 'object') return false
  const section = value as Record<string, unknown>
  return typeof section.access_key === 'string' && section.access_key !== ''
    && typeof section.secret_key === 'string' && section.secret_key !== ''
    && (section.security_token === undefined || typeof section.security_token === 'string')
}

/** Whether a decoded field is a usable e2b section. */
function isE2BSection(value: unknown): value is E2BSection {
  if (value === null || typeof value !== 'object') return false
  const section = value as Record<string, unknown>
  return typeof section.api_key === 'string' && section.api_key !== ''
    && typeof section.expired_at === 'string' && section.expired_at !== ''
    && (section.ak_fingerprint === undefined || typeof section.ak_fingerprint === 'string')
}

/**
 * Read the whole bundle, migrating a legacy layout on the way.
 *
 * Migration is lazy and idempotent: the first read that finds no bundle but
 * finds legacy entries merges them into one record, writes it, and removes the
 * old entries. A failed write leaves the legacy entries alone, so the next read
 * tries again — the person is never left with neither layout.
 *
 * @param store - the caller's credential store.
 * @returns the bundle; empty when nothing is stored.
 */
export function readCredentials(store: CredentialsStore): CredentialBundle {
  const stored = store.get(CREDENTIAL_ACCOUNT)
  if (stored !== undefined) return decodeBundle(stored)

  const migrated = migrateLegacy(store)
  if (migrated === undefined) return {}
  return migrated
}

/**
 * Merge the legacy entries into one record and remove the old ones.
 *
 * @param store - the caller's credential store.
 * @returns the migrated bundle, or `undefined` when there was nothing to move.
 */
function migrateLegacy(store: CredentialsStore): CredentialBundle | undefined {
  const ak = store.get(LEGACY_ACCOUNTS[0])
  const sk = store.get(LEGACY_ACCOUNTS[1])
  const token = store.get(LEGACY_ACCOUNTS[2])
  const legacyKey = store.get(LEGACY_E2B_ACCOUNT)

  const huaweicloud: HuaweiCloudSection | undefined =
    ak !== undefined && ak !== '' && sk !== undefined && sk !== ''
      ? {
        access_key: ak,
        secret_key: sk,
        ...(token === undefined || token === '' ? {} : { security_token: token }),
      }
      : undefined

  // The legacy e2b entry held `{ key, expiresAt, akFingerprint }`. Re-keyed to
  // the bundle's snake-case spelling; an older bare key still reads as one that
  // never expires, which is how the reader treated it.
  const aisleE2B = legacyE2BSection(legacyKey)

  if (huaweicloud === undefined && aisleE2B === undefined) return undefined

  const bundle: CredentialBundle = {
    ...(huaweicloud === undefined ? {} : { huaweicloud }),
    ...(aisleE2B === undefined ? {} : { aishell_e2b: aisleE2B }),
  }

  try {
    store.set(CREDENTIAL_ACCOUNT, encodeBundle(bundle))
  } catch {
    // Could not write the merged record — leave the legacy entries in place so
    // the next read retries rather than losing the credentials.
    return bundle
  }
  for (const account of LEGACY_ACCOUNTS) store.delete(account)
  store.delete(LEGACY_E2B_ACCOUNT)
  return bundle
}

/** Read one legacy e2b entry into its bundle section. */
function legacyE2BSection(raw: string | undefined): E2BSection | undefined {
  if (raw === undefined || raw === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Not JSON at all: a bare key. Its expiry is unknown, which reads the same
    // as "does not expire"; the gateway's 401 path covers the difference.
    return { api_key: raw, expired_at: FOREVER_EXPIRY }
  }
  const candidate = parsed as { key?: unknown, expiresAt?: unknown, akFingerprint?: unknown } | null
  if (candidate === null || typeof candidate !== 'object') return undefined
  if (typeof candidate.key !== 'string' || candidate.key === '') return undefined
  return {
    api_key: candidate.key,
    expired_at: typeof candidate.expiresAt === 'string' ? candidate.expiresAt : FOREVER_EXPIRY,
    ...(typeof candidate.akFingerprint === 'string' && candidate.akFingerprint !== ''
      ? { ak_fingerprint: candidate.akFingerprint }
      : {}),
  }
}

/** The expiry recorded for a key that does not expire. */
export const FOREVER_EXPIRY = '9999-12-31T23:59:59.000Z'

/**
 * Read the Huawei Cloud pair.
 *
 * AK and SK are read together and treated as one unit: half a pair reads as no
 * credentials rather than an error, so a partially-configured machine gets
 * "authenticate first" instead of a signing failure with no remedy. The
 * SecurityToken is optional and is omitted entirely when absent — an empty
 * string would sign as a third header the gateway then rejects.
 *
 * @param store - the caller's credential store.
 * @returns the pair, or `undefined` when the AK/SK pair is incomplete.
 */
export function readStoredPair(store: CredentialsStore): SignCredentials | undefined {
  const section = readCredentials(store).huaweicloud
  if (section === undefined) return undefined
  return {
    ak: section.access_key,
    sk: section.secret_key,
    ...(section.security_token === undefined ? {} : { securityToken: section.security_token }),
  }
}

/**
 * Whether a complete Huawei Cloud pair is stored.
 *
 * @param store - the caller's credential store.
 */
export function hasStoredPair(store: CredentialsStore): boolean {
  return readStoredPair(store) !== undefined
}

/**
 * Read the stored e2b key.
 *
 * @param store - the caller's credential store.
 * @returns the section, or `undefined` when no key is stored.
 */
export function readE2BKey(store: CredentialsStore): E2BSection | undefined {
  return readCredentials(store).aishell_e2b
}

/**
 * Apply one change to the bundle and write it back.
 *
 * The updater receives the current bundle and returns the next one. Returning
 * `undefined` aborts the write, which is how a caller says "nothing changed" —
 * that matters because every write is a full re-encode, and needlessly
 * rewriting a record while another process reads it is how a spurious
 * "credentials changed" is produced.
 *
 * @param store - the caller's credential store.
 * @param update - computes the next bundle.
 * @returns the bundle now stored.
 */
export function updateCredentials(
  store: CredentialsStore,
  update: (current: CredentialBundle) => CredentialBundle | undefined,
): CredentialBundle {
  const current = readCredentials(store)
  const next = update(current)
  if (next === undefined) return current
  store.set(CREDENTIAL_ACCOUNT, encodeBundle(next))
  return next
}

/**
 * Store the Huawei Cloud pair, replacing any previous one.
 *
 * One write, so the pair can never be left half-replaced. A save without a
 * token removes a previously stored one: a token belongs to the credential set
 * that carried it, and inheriting a stale one would sign the next request with
 * someone else's session.
 *
 * @param store - the caller's credential store.
 * @param credentials - the verified pair.
 */
export function writeHuaweiCloud(store: CredentialsStore, credentials: SignCredentials): void {
  updateCredentials(store, current => ({
    ...current,
    huaweicloud: {
      access_key: credentials.ak,
      secret_key: credentials.sk,
      ...(credentials.securityToken === undefined ? {} : { security_token: credentials.securityToken }),
    },
  }))
}

/**
 * Store an e2b key.
 *
 * @param store - the caller's credential store.
 * @param key - the section to store.
 */
export function writeE2BKey(store: CredentialsStore, key: E2BSection): void {
  updateCredentials(store, current => ({ ...current, aishell_e2b: key }))
}

/**
 * Remove the stored e2b key, leaving the Huawei Cloud pair alone.
 *
 * @param store - the caller's credential store.
 */
export function clearE2BKey(store: CredentialsStore): void {
  updateCredentials(store, current => {
    if (current.aishell_e2b === undefined) return undefined
    const { aishell_e2b: _removed, ...rest } = current
    return rest
  })
}

/**
 * Remove every credential this repo writes.
 *
 * The whole record goes, so a clear cannot leave a token or a key behind for
 * the next pair to inherit. Deleting an absent entry is a no-op in every
 * backend, and the legacy entries are removed too so a half-migrated store does
 * not come back.
 *
 * @param store - the caller's credential store.
 */
export function clearCredentials(store: CredentialsStore): void {
  store.delete(CREDENTIAL_ACCOUNT)
  for (const account of LEGACY_ACCOUNTS) store.delete(account)
  store.delete(LEGACY_E2B_ACCOUNT)
}

/**
 * A short, stable digest of an AK, for recording which identity minted a key.
 *
 * The AK rather than the pair: the SK can be rotated independently while the
 * account stays the same, and the tenant the gateway derives is the account. A
 * digest rather than the AK itself keeps the bundle from carrying a second
 * readable copy of a credential identifier.
 *
 * @param ak - the access key.
 */
export function fingerprint(ak: string): string {
  return createHash('sha256').update(ak, 'utf8').digest('hex')
}