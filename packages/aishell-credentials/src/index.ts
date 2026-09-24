/**
 * aishell credentials host plugin.
 *
 * Registers the `aishell` settings namespace so the web Settings page can
 * render an AK/SK form (the browser half in `src/client/`). Values written
 * through that form are watched and transferred into the credential store
 * (OS keyring with memory fallback), then cleared from the settings document
 * — the credential store is the sole durable store, the settings file carries
 * no plaintext after the watch settles.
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
}

/** Settings schema for the `aishell` namespace — secret fields redacted on the wire. */
const AishellSettingsSchema = z.object({
  accessKeyId: z.string().role('secret').default(''),
  secretAccessKey: z.string().role('secret').default(''),
  securityToken: z.string().role('secret').default(''),
  credentialsStored: z.boolean().default(false),
})

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

/** Settings namespace owned by this plugin. */
const NAMESPACE = 'aishell' as SettingsNamespace

export const name = 'aishell-client-credentials'
export const inject = ['settings']

export function apply(ctx: Context): void {
  const store = createCredentialsStore()

  // Register the settings namespace. The web Settings page reads the schema
  // and renders a form (the client half in src/client/). watch() transfers
  // values into the credential store, then clears the plaintext from the
  // settings document so the file carries no durable secret.
  const scope = ctx.settings.register<typeof NAMESPACE, AishellSettings>(NAMESPACE, AishellSettingsSchema)

  // watch() transfers values into the credential store, then clears the
  // plaintext from the settings document. After clearing, a non-secret
  // `credentialsStored` flag is written so the client's loadStatus() can
  // report presence without reading the keyring (which it cannot reach).
  // The `replace({})` triggers watch again with empty values; the guard
  // `if (hasValues)` breaks that cycle. Store writes are synchronous, so
  // the values are durable before the clear.
  scope.watch((next: AishellSettings) => {
    const { accessKeyId, secretAccessKey, securityToken } = next
    const hasValues = accessKeyId || secretAccessKey || securityToken
    if (accessKeyId) { store.set(AK_ACCOUNT, accessKeyId) }
    if (secretAccessKey) { store.set(SK_ACCOUNT, secretAccessKey) }
    if (securityToken) { store.set(TOKEN_ACCOUNT, securityToken) }
    if (hasValues) {
      // Clear plaintext values, then set a non-secret presence flag so the
      // client's loadStatus() can report "credentials stored" without reading
      // the keyring (which it cannot reach). Done via ctx.settings.mutate for
      // a single atomic commit — separate update/replace calls would each
      // fire this watch independently and re-enter.
      void ctx.settings.mutate(NAMESPACE, [
        { op: 'unset', path: ['accessKeyId'] },
        { op: 'unset', path: ['secretAccessKey'] },
        { op: 'unset', path: ['securityToken'] },
        { op: 'set', path: ['credentialsStored'], value: true },
      ])
    }
  })
}
