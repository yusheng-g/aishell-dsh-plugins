/**
 * The waiting spinner's keyframes.
 *
 * ## Why not inline styles
 *
 * A rotation needs `@keyframes`, which no inline style can express. The two
 * options are a CSS module (this package's client build does not run one) or a
 * tag installed at runtime — and this repo already has the second pattern for
 * exactly this: `installChipStyles` in `./huawei-mark.ts`, whose module note
 * records why an `id`-guarded module-level install is wrong (the client loader
 * sweeps `style[data-plugin]` on teardown, so an outliving tag makes a reload
 * keep the *old* rule for the life of the tab).
 *
 * So: one `ctx.effect` per sheet, a disposer that removes the tag, and the
 * same `data-plugin` / `data-plugin-css` markers.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/spinner
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'

/** Class the waiting spinner carries. */
export const SPINNER_CLASS = 'aishell-spinner'

/** Marker identifying this sheet, so teardown sweeps exactly it. */
const SPINNER_STYLE_KEY = 'aishell-credentials:spinner'

/** Plugin id the loader attributes the tag to. */
const PLUGIN_ID = '@huaweidevtools/aishell-dsh-client-credentials'

/**
 * Install the spinner keyframes for the lifetime of the plugin fiber.
 *
 * Respects `prefers-reduced-motion`: a continuous rotation is exactly the kind
 * of motion that setting exists to suppress, and the countdown beside it still
 * conveys that work is in progress.
 *
 * @param ctx - the client context, for `ctx.effect`.
 */
export function installSpinnerStyles(ctx: ClientContext): void {
  if (typeof document === 'undefined') return
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = PLUGIN_ID
    tag.dataset.pluginCss = SPINNER_STYLE_KEY
    tag.textContent =
      `@keyframes ${SPINNER_CLASS}-rotate{to{transform:rotate(360deg)}}`
      + `.${SPINNER_CLASS}{display:inline-block;border-radius:50%;`
      + `border:2px solid var(--dsw-alias-border-l4);`
      + `border-top-color:var(--dsw-alias-label-secondary);`
      + `animation:${SPINNER_CLASS}-rotate .8s linear infinite}`
      + `@media (prefers-reduced-motion:reduce){.${SPINNER_CLASS}{animation:none}}`
    document.head.appendChild(tag)
    return () => { tag.remove() }
  }, 'aishell-credentials: spinner styles')
}
