/**
 * aishell brand browser-half — occupies the generic browser-brand slots.
 *
 * Fills the sidebar brand slots (mark + name) and the conversation hero brand
 * mark, plus a "Powered by deepseek-harness" label in the sidebar footer.
 * Replaces the default DeepSeek fish mark with the AI Shell icon/logo.
 *
 * @module @huaweidevtools/aishell-dsh-brand/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AishellBrandMark, AishellBrandName, AishellHeroBrandMark } from './Brand.tsx'
import { installTitleShadow } from './title-shadow.ts'

/** Required service: the UI slot registry. */
export const inject = ['slots']

export function apply(ctx: ClientContext): void {
  // priority: -1 shadows the official brand (priority 0, lower renders).
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark', priority: -1 }, AishellBrandMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name', priority: -1 }, AishellBrandName))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: -1 }, AishellHeroBrandMark))
  // Window title: the product name in document.title is digest-protected
  // in the dsh tree, so it is shadowed here at every write. ctx.effect
  // disposes with the plugin, restoring the official title (a default,
  // not a force). No-op outside a DOM environment.
  if (typeof document !== 'undefined') {
    ctx.effect(() => installTitleShadow(document), 'aishell-brand: window title shadow')
  }
}
