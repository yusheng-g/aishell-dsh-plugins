/**
 * aishell credentials host plugin.
 *
 * Declares the Huawei Cloud AK/SK form as this plugin's Cordis Config — the
 * profile-owned settings model: volatile `role('secret')` fields the Settings
 * surfaces edit through the active profile, with no separately registered
 * settings namespace. The browser half in `src/client/` renders the section.
 *
 * The credential store (OS keyring with memory fallback) stays the sole
 * durable secret store: whenever secret values land in this entry's config —
 * saved from the settings form, or left in the profile patch by a crashed
 * clear — they are transferred into the store and then cleared from the
 * config, so the profile document carries no plaintext once the transfer
 * settles. A non-secret `credentialsStored` flag stays behind so the browser
 * half can report presence without reading the keyring (which it cannot
 * reach).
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

/** Plugin config — every field volatile, so settings edits apply without remounting the plugin. */
export interface Config {
  /** Huawei Cloud Access Key Id; transferred to the credential store, then cleared. */
  accessKeyId: Volatile<string>
  /** Huawei Cloud Secret Access Key; transferred to the credential store, then cleared. */
  secretAccessKey: Volatile<string>
  /** Optional temporary Security Token; transferred to the credential store, then cleared. */
  securityToken: Volatile<string>
  /** Presence flag the browser half reads; true once credentials reached the store. */
  credentialsStored: Volatile<boolean>
}

/** Settings schema for this entry — secret fields redacted on the wire. */
export const Config = z.object({
  accessKeyId: z.string().role('secret').default('').volatile(),
  secretAccessKey: z.string().role('secret').default('').volatile(),
  securityToken: z.string().role('secret').default('').volatile(),
  credentialsStored: z.boolean().default(false).volatile(),
})

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

export const name = 'aishell-client-credentials'
export const inject = ['settings']

export function apply(ctx: Context, config: Config): void {
  const store = createCredentialsStore()
  // Settings namespace of this entry is the Loader row id; absent when mounted
  // without the Loader, where there is no profile document to clear.
  const ns = ctx.fiber.entry?.options.id
  let stored = config.credentialsStored.get()

  /** Transfer config-held secrets into the store, then clear them from the profile document. */
  const settle = (): void => {
    const accessKeyId = config.accessKeyId.get()
    const secretAccessKey = config.secretAccessKey.get()
    const securityToken = config.securityToken.get()
    if (accessKeyId || secretAccessKey || securityToken) {
      if (accessKeyId) { store.set(AK_ACCOUNT, accessKeyId) }
      if (secretAccessKey) { store.set(SK_ACCOUNT, secretAccessKey) }
      // A save without a token removes a previously stored one, so rotation cannot leave a stale token behind.
      if (securityToken) { store.set(TOKEN_ACCOUNT, securityToken) } else { store.delete(TOKEN_ACCOUNT) }
      stored = true
      if (ns === undefined) return
      void ctx.settings.mutate(ns, [
        { op: 'unset', path: ['accessKeyId'] },
        { op: 'unset', path: ['secretAccessKey'] },
        { op: 'unset', path: ['securityToken'] },
        { op: 'set', path: ['credentialsStored'], value: true },
      ]).catch((error: unknown) => {
        // A refused clear leaves the values in the profile document; the next
        // activation retries the transfer, so this is logged, not fatal.
        ctx.logger.warn(error)
      })
      return
    }
    // All three empty with the flag lowered: the user cleared the credentials.
    if (stored && !config.credentialsStored.get()) {
      store.delete(AK_ACCOUNT)
      store.delete(SK_ACCOUNT)
      store.delete(TOKEN_ACCOUNT)
      stored = false
    }
  }

  // Values can sit in the profile document after a crashed clear or a manual
  // patch edit; a keyring backend failing here must not fail activation.
  try { settle() } catch (error) { ctx.logger.warn(error) }
  ctx.on('loader/volatile-update', () => { settle() })
  // The browser half renders its own settings section; suppress the auto-generated page.
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber))
}
