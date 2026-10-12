/**
 * aishell LLM browser half — fills the Models page's provider-card seat.
 *
 * The Models page's Edit card for an adapter family it does not know renders
 * the host's fallback hint and nothing editable. This plugin owns the family,
 * so it fills the card itself through the `settings.models.provider-card`
 * seat (keyed by the `aishell-llm` settings namespace, which the Host half's
 * directory entry names): a read-only credential line (managed by
 * `aishell-credentials`, shown with the verified account name) and the live
 * gateway model catalog, read from the Host half's `api/aishell/models` route
 * — the same cache `listModels` serves, so the card and the pickers cannot
 * disagree about what the gateway carries.
 *
 * @module @huaweidevtools/aishell-dsh-llm/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: merges the `settings.models.provider-card` slot and its owner
// props (the Models section declares them; a registrant depends on this
// package for the declaration).
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { AishellProviderCard } from './ProviderCard.tsx'

export type { AishellProviderCard, AishellProviderCardProps } from './ProviderCard.tsx'

/** The settings namespace aishell-credentials owns (the card reads its status). */
const AISHELL_CREDENTIALS_NS = 'aishell-client-credentials'

/** The non-secret status fields the card derives from that namespace. */
interface AishellSettings {
  readonly credentialsStored?: boolean
  readonly accessKeyIdHint?: string
}

/** Required services. */
export const inject = ['slots', 'configForms']

export function apply(ctx: ClientContext): void {
  const form = ctx.configForms.get<AishellSettings>(AISHELL_CREDENTIALS_NS)
  const status: SnapshotStore<{ credentialsStored: boolean, accessKeyIdHint: string }> =
    createSnapshotStore({ credentialsStored: false, accessKeyIdHint: '' })
  const derive = (): void => {
    const value = form.getSnapshot().value
    status.set({
      credentialsStored: value?.credentialsStored === true,
      accessKeyIdHint: value?.accessKeyIdHint ?? '',
    })
  }
  ctx.effect(() => form.subscribe(derive), 'aishell-llm: credential presence for the models card')
  derive()

  // The namespace is aishell-credentials', so the card follows it through
  // `whileServed` — a deployment without that plugin (this LLM package
  // installed standalone) shows no trace of the credential line instead of a
  // permanently-false store read.
  ctx.effect(() => ctx.configForms.whileServed([AISHELL_CREDENTIALS_NS], () =>
    ctx.slots.inject('settings.models.provider-card', () =>
      ctx.slots.register({
        name: 'settings.models.provider-card',
        // `keyed` slots dispatch by the card's settings namespace; the Host
        // half's directory entry names this entry's id, and the aggregate
        // bundle keeps the row id `aishell-llm`, so the same key serves
        // bundled and standalone installs.
        key: 'aishell-llm',
        inject: (): { hooks: { credentials: typeof status } } => ({ hooks: { credentials: status } }),
      }, AishellProviderCard))), 'aishell-llm: models page provider card')
}
