/**
 * Browser-half entry: registers the AI Shell credentials section into the
 * web Settings page. The form writes AK/SK/SecurityToken through the DSH
 * settings scope (`ctx.settingsScope.bind({namespace})`) into the `aishell`
 * namespace; the Host half's `watch()` transfers those values into the
 * credential store and clears the plaintext from the settings document.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SettingsScopeSpec } from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section' entry) and ctx.settingsScope.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the ctx.remote merge.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the Conversation slot contracts ('conversation.composer.dock').
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AishellCredentialsSection } from './AishellCredentialsSection.tsx'
import type { AishellCredentialsInjected } from './AishellCredentialsSection.tsx'
import { AishellAccountHint, type AishellAccountHintInjected } from './AishellAccountHint.tsx'

/** Credential presence descriptor (values never cross the wire). */
export interface CredentialStatus {
  readonly hasAccessKey: boolean
  readonly hasSecretKey: boolean
  readonly hasSecurityToken: boolean
  readonly accessKeyIdHint: string
  readonly lastError: string
}

/** Settings fields this section edits (secret fields, redacted on the wire). */
interface AishellSettings {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly securityToken: string
  readonly credentialsStored: boolean
  readonly accessKeyIdHint: string
  readonly lastError: string
}

/** Settings namespace owned by the Host half. */
const NAMESPACE = 'aishell'

/** Settings scope spec for the `aishell` namespace. */
const SCOPE_SPEC: SettingsScopeSpec<AishellSettings> = { namespace: NAMESPACE }

/** Required services. */
export const inject = ['slots', 'locale', 'settingsScope', 'remote']

export function apply(ctx: ClientContext): void {
  // Bind a settings scope over the `aishell` namespace. ctx.settingsScope is
  // provided by @deepseek-ai/dsh-client-ui-settings; the bound scope mirrors
  // the Host-side namespace and exposes getSnapshot/subscribe/set/unset.
  const settingsScope = ctx.settingsScope.bind<AishellSettings>(SCOPE_SPEC)

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section',
      id: 'aishell',
      order: 50,
      label: () => 'AI Shell',
      inject: (): AishellCredentialsInjected => ({
        settings: settingsScope,
        loadStatus: async () => {
          const snap = settingsScope.getSnapshot()
          // The host watch writes a non-secret `credentialsStored` flag after
          // transferring AK/SK to the keyring — checking the secret fields'
          // presence in `user` does not work (replace/mutate clears them).
          // The flag is all-or-nothing: AK/SK are stored as a pair.
          const stored = snap.value?.credentialsStored === true
          return {
            hasAccessKey: stored,
            hasSecretKey: stored,
            hasSecurityToken: stored,
            accessKeyIdHint: snap.value?.accessKeyIdHint ?? '',
            lastError: snap.value?.lastError ?? '',
          }
        },
        save: async (ak, sk, token) => {
          // One atomic mutate so the Host watch fires once with all three
          // values present — separate set() calls each trigger the watch,
          // whose trailing replace({}) clears siblings before they land.
          await settingsScope.mutate([
            { op: 'set', path: ['accessKeyId'], value: ak },
            { op: 'set', path: ['secretAccessKey'], value: sk },
            token
              ? { op: 'set', path: ['securityToken'], value: token }
              : { op: 'unset', path: ['securityToken'] },
          ])
        },
        clear: async () => {
          // Unset the secrets AND the presence flag together. The Host watch
          // distinguishes a real clear from its own save-echo by the flag:
          // after a save, the echo fires with secrets empty but
          // `credentialsStored` true (we just set it) — so the Host keeps the
          // keyring. After a clear, `credentialsStored` is unset here, so the
          // Host sees secrets empty + flag gone and wipes the keyring.
          await settingsScope.mutate([
            { op: 'unset', path: ['accessKeyId'] },
            { op: 'unset', path: ['secretAccessKey'] },
            { op: 'unset', path: ['securityToken'] },
            { op: 'unset', path: ['credentialsStored'] },
          ])
        },
      }),
    }, AishellCredentialsSection))

  // Account hint chip under the composer — shows the redacted current Access
  // Key ID so the user sees which account their chat is signed as without
  // opening Settings. Reads the non-secret `accessKeyIdHint` field written by
  // the Host watch; renders nothing when no credentials are stored.
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'aishell-account',
      order: 30,
      inject: (): AishellAccountHintInjected => ({ settings: settingsScope }),
    }, AishellAccountHint))
}
