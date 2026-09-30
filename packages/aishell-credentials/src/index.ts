/**
 * aishell credentials host plugin.
 *
 * Declares the Huawei Cloud AK/SK form as this plugin's Cordis Config — the
 * profile-owned settings model: volatile `role('secret')` fields the Settings
 * surfaces edit through the active profile, with no separately registered
 * settings namespace. The browser half in `src/client/` renders the section.
 *
 * The credential store (OS keyring with memory fallback) stays the sole
 * durable secret store: incoming values are verified against the Huawei
 * Cloud IAM API and only on success transferred into the store, then cleared
 * from the config, so the profile document carries no plaintext once the
 * transfer settles. Non-secret `credentialsStored`, the verified account
 * name `accessKeyIdHint`, and a `lastError` verdict stay behind for the
 * browser half, which cannot reach the keyring.
 *
 * This plugin owns credential management; `aishell-tokenhub` only consumes the
 * stored credentials.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the ctx.settings merge (SettingsForms).
import type {} from '@deepseek-ai/dsh-settings'
// Type-only: pulls the loader Events merge (the 'loader/volatile-update' key).
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { createCredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'
import { sign } from '@huaweicloud/aishell-dsh-credentials-store/signer'

/** Plugin config — every field volatile, so settings edits apply without remounting the plugin. */
export interface Config {
  /** Huawei Cloud Access Key Id; verified, transferred to the credential store, then cleared. */
  accessKeyId: Volatile<string>
  /** Huawei Cloud Secret Access Key; verified, transferred to the credential store, then cleared. */
  secretAccessKey: Volatile<string>
  /** Optional temporary Security Token; verified, transferred to the credential store, then cleared. */
  securityToken: Volatile<string>
  /** Presence flag the browser half reads; true once credentials reached the store. */
  credentialsStored: Volatile<boolean>
  /** Account name the Host's IAM verification wrote; the composer hint chip reads it. */
  accessKeyIdHint: Volatile<string>
  /** Readable verification failure the client form displays; set when the IAM check rejects. */
  lastError: Volatile<string>
}

/** Settings schema for this entry — secret fields redacted on the wire. */
export const Config = z.object({
  accessKeyId: z.string().role('secret').default('').volatile(),
  secretAccessKey: z.string().role('secret').default('').volatile(),
  securityToken: z.string().role('secret').default('').volatile(),
  credentialsStored: z.boolean().default(false).volatile(),
  accessKeyIdHint: z.string().default('').volatile(),
  lastError: z.string().default('').volatile(),
})

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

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

export function apply(ctx: Context, config: Config): void {
  const store = createCredentialsStore()
  // Settings namespace of this entry is the Loader row id; absent when mounted
  // without the Loader, where there is no profile document to clear.
  const ns = ctx.fiber.entry?.options.id
  let stored = config.credentialsStored.get()

  /** Write one mutate batch to the profile document; a refused write only logs. */
  const write = (ops: Parameters<typeof ctx.settings.mutate>[1]): void => {
    if (ns === undefined) return
    void ctx.settings.mutate(ns, ops).catch((error: unknown) => {
      // A refused write leaves the fields in the profile document; the next
      // activation retries the transfer, so this is logged, not fatal.
      ctx.logger.warn(error)
    })
  }

  /**
   * Transfer config-held secrets into the store, then clear them from the
   * profile document. Incoming values are verified against IAM first: on
   * success the keyring is written and the account-name hint replaces the
   * plaintext; on failure the plaintext is cleared and `lastError` carries
   * the verdict, with the keyring untouched.
   */
  const settle = (): void => {
    const accessKeyId = config.accessKeyId.get()
    const secretAccessKey = config.secretAccessKey.get()
    const securityToken = config.securityToken.get()
    if (accessKeyId || secretAccessKey || securityToken) {
      void verifyCredentials(accessKeyId, secretAccessKey, securityToken || undefined)
        .then((accountName) => {
          // Verified — write the complete set to the keyring.
          store.delete(AK_ACCOUNT)
          store.delete(SK_ACCOUNT)
          store.delete(TOKEN_ACCOUNT)
          store.set(AK_ACCOUNT, accessKeyId)
          store.set(SK_ACCOUNT, secretAccessKey)
          // A save without a token removes a previously stored one, so rotation cannot leave a stale token behind.
          if (securityToken) { store.set(TOKEN_ACCOUNT, securityToken) } else { store.delete(TOKEN_ACCOUNT) }
          stored = true
          write([
            { op: 'unset', path: ['accessKeyId'] },
            { op: 'unset', path: ['secretAccessKey'] },
            { op: 'unset', path: ['securityToken'] },
            { op: 'set', path: ['credentialsStored'], value: true },
            { op: 'set', path: ['accessKeyIdHint'], value: accountName },
            { op: 'unset', path: ['lastError'] },
          ])
        })
        .catch((error: unknown) => {
          // Verification failed — do NOT store. Clear the plaintext and
          // surface the error so the form can show it.
          write([
            { op: 'unset', path: ['accessKeyId'] },
            { op: 'unset', path: ['secretAccessKey'] },
            { op: 'unset', path: ['securityToken'] },
            { op: 'set', path: ['lastError'], value: error instanceof Error ? error.message : String(error) },
          ])
        })
      return
    }
    // All three empty with the flag lowered: the user cleared the credentials.
    if (stored && !config.credentialsStored.get()) {
      store.delete(AK_ACCOUNT)
      store.delete(SK_ACCOUNT)
      store.delete(TOKEN_ACCOUNT)
      stored = false
      write([
        { op: 'unset', path: ['accessKeyIdHint'] },
        { op: 'unset', path: ['lastError'] },
      ])
    }
  }

  // The keyring is the sole source of truth for credential presence. On boot
  // we reconcile the config-held cache against it: a complete keyring gets its
  // account-name hint re-verified (IAM is fast; if unreachable the hint falls
  // back to a masked AK so the UI is not stuck), and a stale stored flag over
  // an empty keyring is cleared before any UI reads it.
  const ak = store.get(AK_ACCOUNT)
  const sk = store.get(SK_ACCOUNT)
  const token = store.get(TOKEN_ACCOUNT)
  if (ak && sk) {
    void verifyCredentials(ak, sk, token)
      .then((accountName) => {
        write([
          { op: 'set', path: ['credentialsStored'], value: true },
          { op: 'set', path: ['accessKeyIdHint'], value: accountName },
          { op: 'unset', path: ['lastError'] },
        ])
      })
      .catch(() => {
        write([
          { op: 'set', path: ['credentialsStored'], value: true },
          { op: 'set', path: ['accessKeyIdHint'], value: ak.length > 10 ? `${ak.slice(0, 6)}...${ak.slice(-4)}` : 'AK' },
        ])
      })
  } else if (stored) {
    // Config says stored but the keyring is empty/partial — clear the stale flag.
    store.delete(AK_ACCOUNT)
    store.delete(SK_ACCOUNT)
    store.delete(TOKEN_ACCOUNT)
    stored = false
    write([
      { op: 'unset', path: ['credentialsStored'] },
      { op: 'unset', path: ['accessKeyIdHint'] },
      { op: 'unset', path: ['lastError'] },
    ])
  }

  // Values can sit in the profile document after a crashed clear or a manual
  // patch edit; a keyring backend failing here must not fail activation.
  try { settle() } catch (error) { ctx.logger.warn(error) }
  ctx.on('loader/volatile-update', () => { settle() })
  // The browser half renders its own settings section; suppress the auto-generated page.
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber))
}
