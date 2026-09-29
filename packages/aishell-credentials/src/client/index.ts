/**
 * Browser-half entry: registers the AI Shell credentials section into the
 * web Settings page, plus the account hint chip under the composer. The
 * section edits this plugin's Host entry config (`aishell-client-credentials`)
 * through `ctx.configForms`; the Host half verifies written credentials
 * against Huawei Cloud IAM, transfers them into the credential store, and
 * clears them from the profile document, leaving the `credentialsStored`
 * presence flag, the verified account-name `accessKeyIdHint`, and a
 * `lastError` verdict the section reports.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section'
// entry) and ctx.configForms.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Conversation slot contracts ('conversation.composer.dock').
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AishellCredentialsSection } from './AishellCredentialsSection.tsx'
import type { AishellCredentialsInjected, CredentialStatus } from './AishellCredentialsSection.tsx'
import { AishellAccountHint, type AishellAccountHintInjected } from './AishellAccountHint.tsx'

/** Config fields of the Host entry this section edits. */
interface AishellSettings {
  readonly accessKeyId?: string
  readonly secretAccessKey?: string
  readonly securityToken?: string
  readonly credentialsStored?: boolean
  readonly accessKeyIdHint?: string
  readonly lastError?: string
}

/** Host entry id (= settings namespace) this page edits. */
const AISHELL_CREDENTIALS_NS = 'aishell-client-credentials'

/** Required services. */
export const inject = ['slots', 'locale', 'configForms']

export function apply(ctx: ClientContext): void {
  const form = ctx.configForms.get<AishellSettings>(AISHELL_CREDENTIALS_NS)
  // Presence + verdict the section and the hint chip report: the Host-written
  // non-secret fields, never the secret fields (the Host clears those after
  // transferring to the keyring).
  const status = createSnapshotStore<CredentialStatus>({
    hasAccessKey: false,
    hasSecretKey: false,
    hasSecurityToken: false,
    accessKeyIdHint: '',
    lastError: '',
  })
  const derive = (): void => {
    const value = form.getSnapshot().value
    const stored = value?.credentialsStored === true
    status.set({
      hasAccessKey: stored,
      hasSecretKey: stored,
      hasSecurityToken: stored,
      accessKeyIdHint: value?.accessKeyIdHint ?? '',
      lastError: value?.lastError ?? '',
    })
  }
  ctx.effect(() => form.subscribe(derive), 'aishell-credentials: credential presence')
  derive()

  ctx.effect(() => ctx.configForms.whileServed([AISHELL_CREDENTIALS_NS], () =>
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'aishell',
      order: 50,
      label: () => 'AI Shell',
      inject: (): AishellCredentialsInjected => ({
        hooks: { credentials: status },
        loadStatus: () => status.getSnapshot(),
        save: async (accessKeyId, secretAccessKey, securityToken) => {
          // One atomic mutate so the Host transfer sees all three values at once.
          const accepted = await form.mutate([
            { op: 'set', path: ['accessKeyId'], value: accessKeyId },
            { op: 'set', path: ['secretAccessKey'], value: secretAccessKey },
            securityToken !== undefined
              ? { op: 'set', path: ['securityToken'], value: securityToken }
              : { op: 'unset', path: ['securityToken'] },
          ])
          if (!accepted) throw new Error('the host refused the write')
        },
        clear: async () => {
          // Blanking the secrets alongside the flag makes Clear win over a
          // transfer still in flight, which would otherwise re-store them.
          const accepted = await form.mutate([
            { op: 'unset', path: ['accessKeyId'] },
            { op: 'unset', path: ['secretAccessKey'] },
            { op: 'unset', path: ['securityToken'] },
            { op: 'set', path: ['credentialsStored'], value: false },
          ])
          if (!accepted) throw new Error('the host refused the write')
        },
      }),
    }, AishellCredentialsSection))), 'aishell-credentials: settings section')

  // Account hint chip under the composer — shows the account name the Host's
  // IAM verification wrote so the user sees which account their chat is signed
  // as without opening Settings; the unconfigured prompt takes its place when
  // no credentials are stored.
  ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'aishell-account',
      order: 30,
      inject: (): AishellAccountHintInjected => ({ hooks: { credentials: status } }),
    }, AishellAccountHint)), 'aishell-credentials: account hint chip')
}
