/**
 * aishell LLM browser half — shadows the Models page's provider row.
 *
 * The page's row for the aishell family is read-only: its profile has no
 * fields the host editor knows how to write, and its credentials live in
 * `aishell-credentials`' own settings section. What the row should tell the
 * user is the one fact the old card extension distilled — ready or not — so
 * the browser half paints it as a status dot beside the row's name and hides
 * the header's Edit button (see `client/provider-row-shadow.ts`).
 *
 * The readiness fact is read from the `aishell-client-credentials` settings
 * namespace (`aishell-credentials` owns it; the shadow never names accounts
 * or manages anything). The shadow follows that namespace through
 * `whileServed`, so a deployment without that plugin (this LLM package
 * installed standalone) shows no trace of the dot either — the fact is
 * unknown, not false.
 *
 * @module @huaweidevtools/aishell-dsh-llm/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.configForms merge (the settings mirror's read
// face, used for the credential-presence derivation below).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { installProviderRowShadow } from './provider-row-shadow.ts'

export type {
  ProviderRowShadowDisposer,
} from './provider-row-shadow.ts'
export {
  installProviderRowShadow,
  ROW_DOT_MARKER,
  ROW_EDIT_HIDDEN,
} from './provider-row-shadow.ts'

/** The settings namespace aishell-credentials owns (the shadow reads its status). */
const AISHELL_CREDENTIALS_NS = 'aishell-client-credentials'

/** The non-secret status field the shadow derives from that namespace. */
interface AishellSettings {
  readonly credentialsStored?: boolean
}

/** Required services. */
export const inject = ['configForms']

export function apply(ctx: ClientContext): void {
  // The row shadow is a browser-side patch; outside a DOM environment (the
  // specs' Node run) there is no Models page to shadow and the install is a
  // no-op.
  if (typeof document === 'undefined') return

  const form = ctx.configForms.get<AishellSettings>(AISHELL_CREDENTIALS_NS)
  let readiness = form.getSnapshot().value?.credentialsStored === true
  let disposeShadow: (() => void) | undefined

  // A reinstall with the fresh fact repaints the dot; the shadow module
  // keeps the DOM work, so this derivation only owns the fact.
  const sync = (): void => {
    disposeShadow?.()
    disposeShadow = installProviderRowShadow(document, readiness)
  }
  const derive = (): void => {
    const next = form.getSnapshot().value?.credentialsStored === true
    if (next !== readiness) {
      readiness = next
      sync()
    }
  }

  // The namespace is aishell-credentials', so the shadow follows it through
  // `whileServed` — a deployment without that plugin shows no trace of the
  // dot instead of painting a permanently-warn one.
  ctx.effect(() => ctx.configForms.whileServed([AISHELL_CREDENTIALS_NS], () => {
    sync()
    return () => { disposeShadow?.(); disposeShadow = undefined }
  }), 'aishell-llm: models page provider row shadow')
  ctx.effect(() => form.subscribe(derive), 'aishell-llm: credential presence for the models row')
}
