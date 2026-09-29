/**
 * Account hint chip rendered under the composer — shows the current Huawei
 * Cloud Access Key ID (redacted) so the user can see at a glance which
 * account their chat is signed as, without opening Settings.
 *
 * Reads the non-secret `accessKeyIdHint` field from the `aishell` settings
 * namespace via {@link SettingsScope.subscribe} / {@link getSnapshot}. The
 * hint is written by the Host half's watch() (first 6 + last 4 chars of the
 * AK) — the full AK never reaches the browser. When no credentials are
 * stored, a muted "未配置华为云 IAM 凭据" prompt takes the chip's place so
 * the user knows to set up credentials before chatting.
 *
 * Layout note: the host renders this entry and ContextMeter (the "N turns /
 * N steps" readout) as siblings inside one block-flow dock container. We
 * promote that container to a flex row with `space-between` via a layout
 * effect, so ContextMeter sits left and this chip sits right on the same
 * row — without relying on float (which collapses the container height).
 */

import { useEffect, useSyncExternalStore, useRef, type ReactNode } from 'react'
import type { SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

/** Settings fields read here (non-secret hint + presence flag only). */
interface AishellSettings {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly securityToken: string
  readonly credentialsStored: boolean
  readonly accessKeyIdHint: string
}

/** Injected handle bound in apply(). */
export interface AishellAccountHintInjected {
  settings: SettingsScope<AishellSettings>
}

/** Full component props: dock owner share + inject face. */
export type AishellAccountHintProps =
  & PropsRuntime<'conversation.composer.dock'>
  & Partial<AishellAccountHintInjected>

/** The prompt shown when no credentials are configured. */
const UNCONFIGURED_TEXT = '未配置华为云 IAM 凭据'

/** Stable class for the chip so the hover rule below can target it. */
const CHIP_CLASS = 'aishell-account-hint'

// Inject once, module-load: a hover background matching ContextMeter's
// trigger (the sidebar gear pill uses the same token on hover).
if (typeof document !== 'undefined' && !document.getElementById('aishell-account-hint-style')) {
  const style = document.createElement('style')
  style.id = 'aishell-account-hint-style'
  style.textContent = `.${CHIP_CLASS}:hover{background:var(--dsw-alias-interactive-bg-hover)}.${CHIP_CLASS}:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:-2px}`
  document.head.appendChild(style)
}

/**
 * Open the Settings modal. DSH does not expose a service API for this — the
 * modal's open state is component-local inside `SettingsRoot`, toggled only by
 * its trigger button. The trigger is the `button[aria-haspopup="dialog"]`
 * inside the `[data-slot="sidebar.settings"]` outlet, which is a stable,
 * slot-key + ARIA-based selector (no CSS-module classnames). Clicking it is
 * the same gesture the sidebar gear makes.
 */
function openSettings(): void {
  const trigger = document.querySelector<HTMLButtonElement>(
    '[data-slot="sidebar.settings"] button[aria-haspopup="dialog"]',
  )
  trigger?.click()
}

/**
 * Render the current account hint, or a setup prompt when credentials are
 * absent.
 *
 * `useSyncExternalStore` keeps the chip live: saving credentials in Settings
 * publishes a new snapshot through the bound scope, and the chip updates in
 * place without a remount — the prompt disappears the moment a hint lands.
 *
 * A layout effect promotes the host dock container (the parent element) to
 * `display:flex; justify-content:space-between` so this chip shares a row
 * with ContextMeter instead of stacking above it. The effect restores the
 * original display on cleanup so it never leaks into other dock entries.
 */
export function AishellAccountHint({ settings }: AishellAccountHintProps): ReactNode {
  const hint = useSyncExternalStore(
    (listener) => settings?.subscribe(listener) ?? (() => {}),
    () => settings?.getSnapshot().value?.accessKeyIdHint ?? '',
    () => '',
  )
  const configured = Boolean(hint)

  // Promote the host dock container to a flex row: chip right, ContextMeter
  // left. The host owns the container's class-based styles; inline `display`
  // wins the cascade, and we restore the prior value on cleanup.
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = ref.current?.parentElement
    if (!host) return
    const priorDisplay = host.style.display
    const priorJustify = host.style.justifyContent
    const priorAlign = host.style.alignItems
    host.style.display = 'flex'
    host.style.justifyContent = 'space-between'
    host.style.alignItems = 'center'
    return () => {
      host.style.display = priorDisplay
      host.style.justifyContent = priorJustify
      host.style.alignItems = priorAlign
    }
  }, [])

  return (
    <div
      ref={ref}
      className={CHIP_CLASS}
      role="button"
      tabIndex={0}
      aria-label={configured ? `Signed in as ${hint} — open Settings` : 'No credentials configured — open Settings'}
      onClick={openSettings}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSettings() } }}
      style={{
        // Match ContextMeter's trigger styling (the "N turns / N steps" pill
        // beside us): transparent ground, no border, pill radius, same font
        // metrics — so the chip reads as a sibling, not a foreign object.
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        flex: 'none',
        marginLeft: 'auto',
        padding: '1px 8px',
        fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
        color: configured
          ? 'var(--dsw-alias-label-tertiary)'
          : 'var(--dsw-alias-state-warn-label)',
        background: 'transparent',
        border: 'none',
        borderRadius: 24,
        cursor: 'pointer',
        userSelect: 'none',
        whiteSpace: 'nowrap',
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
      title={configured ? `Signed in as ${hint} — click to manage` : `${UNCONFIGURED_TEXT} — click to set up`}
    >
      <span
        aria-hidden
        style={{
          color: configured
            ? 'var(--dsw-alias-state-success-primary)'
            : 'var(--dsw-alias-state-warn-label)',
        }}
      >
        {configured ? '●' : '○'}
      </span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {configured ? hint : UNCONFIGURED_TEXT}
      </span>
    </div>
  )
}
