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
import { installFaviconShadow } from './favicon-shadow.ts'
import { installRunningMarkShadow } from './running-mark-shadow.ts'
import { installRunningTextShadow } from './running-text-shadow.ts'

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
  // The three brand residues below live in the digest-protected dsh tree
  // with no slot to occupy, so each is shadowed at runtime instead. Every
  // install returns a disposer and ctx.effect runs it when the plugin goes
  // away, restoring the official behavior (a default, not a force). Each
  // is a no-op outside a DOM environment.
  if (typeof document !== 'undefined') {
    // Window title: the product name in document.title is rewritten at
    // every write.
    ctx.effect(() => installTitleShadow(document), 'aishell-brand: window title shadow')
    // Browser tab icon (and, when reachable, the manifest display names):
    // the whale favicon links are repointed at the AI Shell mark.
    ctx.effect(() => installFaviconShadow(document), 'aishell-brand: favicon shadow')
    // Running-status whale tail: hidden and replaced by the AI Shell mark
    // through the same CSS-patch approach the hero headline uses.
    ctx.effect(() => installRunningMarkShadow(document), 'aishell-brand: running mark shadow')
    // Running-status copy: the per-second re-rendered line is rewritten
    // from "深度求索中 / Deep diving" to "思考中 / Thinking".
    ctx.effect(() => installRunningTextShadow(document), 'aishell-brand: running text shadow')
  }
}
