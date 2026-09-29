/**
 * aishell credentials host plugin.
 *
 * Registers the `aishell` settings namespace so the web Settings page can
 * render an AK/SK form (the browser half in `src/client/`). Values written
 * through that form are watched: the host verifies them against the Huawei
 * Cloud IAM API, and only on success transfers them into the credential
 * store (OS keyring with memory fallback), then clears the plaintext from
 * the settings document — the credential store is the sole durable store,
 * the settings file carries no plaintext after the watch settles.
 *
 * This plugin owns credential management; `aishell-tokenhub` only consumes the
 * stored credentials.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import { createCredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'
import { sign } from '@huaweicloud/aishell-dsh-credentials-store/signer'

/**
 * Resolved settings shape for the `aishell` namespace. Declared separately
 * from the schema because schemastery's `z<T>` type parameter does not infer
 * `T` from the schema definition under `skipLibCheck`; the `register` call
 * uses this as the explicit type argument.
 */
interface AishellSettings {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly securityToken: string
  readonly credentialsStored: boolean
  readonly accessKeyIdHint: string
  readonly lastError: string
}

/** Settings schema for the `aishell` namespace — secret fields redacted on the wire. */
const AishellSettingsSchema = z.object({
  accessKeyId: z.string().role('secret').default(''),
  secretAccessKey: z.string().role('secret').default(''),
  securityToken: z.string().role('secret').default(''),
  credentialsStored: z.boolean().default(false),
  accessKeyIdHint: z.string().default(''),
  lastError: z.string().default(''),
})

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

/** Settings namespace owned by this plugin. */
const NAMESPACE = 'aishell' as SettingsNamespace

/** IAM endpoint host. */
const IAM_HOST = 'iam.myhuaweicloud.com'

/**
 * Verify credentials against Huawei Cloud IAM and return the account name.
 *
 * Calls `GET https://iam.myhuaweicloud.com/v3/auth/domains` signed with the
 * AK/SK (and SecurityToken if present — STS temporary credentials carry the
 * same full IAM scope as the permanent credential that minted them). A 200
 * proves the credentials are valid and returns the domain (account) name;
 * a 401/403 rejects them.
 *
 * @returns the account name (domain name).
 * @throws Error with a user-readable message when verification fails.
 */
async function verifyCredentials(ak: string, sk: string, securityToken?: string): Promise<string> {
  const path = '/v3/auth/domains'
  const signed = sign('GET', IAM_HOST, path, {}, '', { ak, sk, ...(securityToken ? { securityToken } : {}) })
  const resp = await fetch(`https://${IAM_HOST}${path}`, { headers: { ...signed } })
  if (resp.status === 401) {
    throw new Error('凭据验证失败：华为云返回未授权（401），请检查 AK/SK 或 Security Token 是否正确')
  }
  if (resp.status === 403) {
    throw new Error('凭据验证失败：该凭据无 IAM 读取权限（403）')
  }
  if (!resp.ok) {
    throw new Error(`凭据验证失败：华为云返回 ${resp.status}`)
  }
  const body = await resp.json() as { domains?: Array<{ name?: string }> }
  const name = body.domains?.[0]?.name
  if (!name) {
    throw new Error('验证成功但未返回账号名')
  }
  return name
}

export const name = 'aishell-client-credentials'
export const inject = ['settings']

export function apply(ctx: Context): void {
  const store = createCredentialsStore()

  // Register the settings namespace. The web Settings page reads the schema
  // and renders a form (the client half in src/client/). watch() verifies
  // values against IAM, then transfers them into the credential store and
  // clears the plaintext from the settings document.
  const scope = ctx.settings.register<typeof NAMESPACE, AishellSettings>(NAMESPACE, AishellSettingsSchema)

  // The keyring is the sole source of truth for credential presence. The
  // non-secret `credentialsStored` flag + `accessKeyIdHint` in settings are
  // only a cache the browser half can read (it cannot reach the keyring). On
  // boot we reconcile that cache against the keyring so a prior run's
  // half-written state is repaired before any UI reads it.
  const ak = store.get(AK_ACCOUNT)
  const sk = store.get(SK_ACCOUNT)
  const token = store.get(TOKEN_ACCOUNT)
  const complete = Boolean(ak) && Boolean(sk)
  const current = scope.get()
  if (complete) {
    // Re-verify on boot to refresh the account-name hint. IAM is fast
    // (~200ms); if unreachable we keep the keyring and fall back to a
    // masked AK so the UI is not stuck. This also repairs stale hints
    // left by older code (masked AK, "***", etc.).
    void verifyCredentials(ak!, sk!, token)
      .then((name) => ctx.settings.mutate(NAMESPACE, [
        { op: 'set', path: ['credentialsStored'], value: true },
        { op: 'set', path: ['accessKeyIdHint'], value: name },
        { op: 'unset', path: ['lastError'] },
      ]))
      .catch(() => {
        void ctx.settings.mutate(NAMESPACE, [
          { op: 'set', path: ['credentialsStored'], value: true },
          { op: 'set', path: ['accessKeyIdHint'], value: ak!.length > 10 ? ak!.slice(0, 6) + '...' + ak!.slice(-4) : 'AK' },
        ])
      })
  } else if (current.credentialsStored === true) {
    // Settings says stored but keyring is empty/partial — clear the stale flag.
    store.delete(AK_ACCOUNT)
    store.delete(SK_ACCOUNT)
    store.delete(TOKEN_ACCOUNT)
    void ctx.settings.mutate(NAMESPACE, [
      { op: 'unset', path: ['credentialsStored'] },
      { op: 'unset', path: ['accessKeyIdHint'] },
    ])
  }

  // watch() verifies incoming credentials against IAM, and only on success
  // transfers them into the credential store. On failure it writes a
  // `lastError` message so the client form can display it, and does NOT
  // store the credentials.
  //
  // Two empty-secrets cases reach the else branch:
  //  • save echo — our own save mutate unsets the secrets but sets
  //    `credentialsStored` true in the same commit, so the re-fired watch
  //    sees secrets empty + flag true. We must NOT wipe the keyring here.
  //  • user clear — the client's clear() unsets the secrets AND the flag,
  //    so the watch sees secrets empty + flag false. Wipe the keyring + hint.
  scope.watch((next: AishellSettings) => {
    const { accessKeyId, secretAccessKey, securityToken } = next
    const hasValues = accessKeyId || secretAccessKey || securityToken
    if (hasValues) {
      // Verify before storing. The incoming plaintext is available right here
      // — no need to read back from the keyring. On failure, clear the
      // plaintext and write lastError; do NOT touch the keyring.
      void verifyCredentials(accessKeyId, secretAccessKey, securityToken || undefined)
        .then((accountName) => {
          // Verified — write the complete set to the keyring.
          store.delete(AK_ACCOUNT)
          store.delete(SK_ACCOUNT)
          store.delete(TOKEN_ACCOUNT)
          store.set(AK_ACCOUNT, accessKeyId)
          store.set(SK_ACCOUNT, secretAccessKey)
          if (securityToken) { store.set(TOKEN_ACCOUNT, securityToken) }

          // Clear plaintext, set the presence flag + account-name hint.
          void ctx.settings.mutate(NAMESPACE, [
            { op: 'unset', path: ['accessKeyId'] },
            { op: 'unset', path: ['secretAccessKey'] },
            { op: 'unset', path: ['securityToken'] },
            { op: 'set', path: ['credentialsStored'], value: true },
            { op: 'set', path: ['accessKeyIdHint'], value: accountName },
            { op: 'unset', path: ['lastError'] },
          ])
        })
        .catch((err: unknown) => {
          // Verification failed — do NOT store. Clear the plaintext and
          // surface the error so the form can show it.
          void ctx.settings.mutate(NAMESPACE, [
            { op: 'unset', path: ['accessKeyId'] },
            { op: 'unset', path: ['secretAccessKey'] },
            { op: 'unset', path: ['securityToken'] },
            { op: 'set', path: ['lastError'], value: err instanceof Error ? err.message : String(err) },
          ])
        })
    } else if (next.credentialsStored !== true && (store.has(AK_ACCOUNT) || next.accessKeyIdHint)) {
      // Secrets empty AND the flag is not set — a genuine user clear (the
      // save echo leaves the flag true, so it skips this). Wipe all three
      // keyring entries and the hint. Guarded by "something remains to clean"
      // so the hint-unset's own watch echo does not re-enter indefinitely.
      store.delete(AK_ACCOUNT)
      store.delete(SK_ACCOUNT)
      store.delete(TOKEN_ACCOUNT)
      void ctx.settings.mutate(NAMESPACE, [
        { op: 'unset', path: ['accessKeyIdHint'] },
      ])
    }
  })
}
