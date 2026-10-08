/**
 * Account hint chip rendered under the composer — shows the account name the
 * Host's IAM verification wrote, so the user can see at a glance which account
 * their chat is signed as, without opening Settings.
 *
 * Reads the non-secret `accessKeyIdHint` through the shared `credentials`
 * hooks compartment (a snapshot store the browser half derives from the Host
 * entry's config snapshot) — the full AK never reaches the browser. When no
 * credentials are stored, a muted "未配置华为云 IAM 凭据" prompt takes the
 * chip's place so the user knows to set up credentials before chatting.
 *
 * Layout note: the host renders this entry and ContextMeter (the "N turns /
 * N steps" readout) as siblings inside one block-flow dock container. We
 * promote that container to a flex row with `space-between` via a layout
 * effect, so ContextMeter sits left and this chip sits right on the same
 * row — without relying on float (which collapses the container height).
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
// Type-only: pulls the Conversation slot contracts this component's props are
// typed against.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsRuntime, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: merges the `aishell` key into LocaleNamespaceMap.
import type {} from './locales.ts'
import type { CredentialStatus } from './AishellCredentialsSection.tsx'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Injected handle bound in apply(). */
export interface AishellAccountHintInjected {
  hooks: {
    /** Credential presence + account hint, rebound by the renderer as useCredentials. */
    credentials: SnapshotStore<CredentialStatus>
  }
  t: TranslateNS<'aishell'>
}

/** Full component props: dock owner share + locale seat + inject face. */
export type AishellAccountHintProps =
  & PropsRuntime<'conversation.composer.dock'>
  & PropsLocale<'aishell'>
  & InjectFace<AishellAccountHintInjected>

/** Stable class for the chip so the hover rule below can target it. */
const CHIP_CLASS = 'aishell-account-hint'

/**
 * Host permission route, written document-relative for the same reason as the
 * credential route: the served index carries `<base href="./">`, so the
 * request lands on the origin that holds the browser session cookie the
 * route's authentication fence requires.
 *
 * The mode lives in the MCP server process, not in DSH — the route relays to
 * it over the plugin's own MCP connection. Nothing here guesses the mode: an
 * unreadable mode renders as unavailable rather than as read-only, so a broken
 * link cannot masquerade as a safe one.
 */
const PERMISSION_ROUTE = 'api/aishell/permission'

/** The two modes, as the server spells them. */
type PermissionMode = 'read_only' | 'read_write'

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

/** Huawei logo SVG path (from simple-icons/huawei). */
const HUAWEI_LOGO_PATH = 'M3.67 6.14S1.82 7.91 1.72 9.78v.35c.08 1.51 1.22 2.4 1.22 2.4 1.83 1.79 6.26 4.04 7.3 4.55 0 0 .06.03.1-.01l.02-.04v-.04C7.52 10.8 3.67 6.14 3.67 6.14zM9.65 18.6c-.02-.08-.1-.08-.1-.08l-7.38.26c.8 1.43 2.15 2.53 3.56 2.2.96-.25 3.16-1.78 3.88-2.3.06-.05.04-.09.04-.09zm.08-.78C6.49 15.63.21 12.28.21 12.28c-.15.46-.2.9-.21 1.3v.07c0 1.07.4 1.82.4 1.82.8 1.69 2.34 2.2 2.34 2.2.7.3 1.4.31 1.4.31.12.02 4.4 0 5.54 0 .05 0 .08-.05.08-.05v-.06c0-.03-.03-.05-.03-.05zM9.06 3.19a3.42 3.42 0 00-2.57 3.15v.41c.03.6.16 1.05.16 1.05.66 2.9 3.86 7.65 4.55 8.65.05.05.1.03.1.03a.1.1 0 00.06-.1c1.06-10.6-1.11-13.42-1.11-13.42-.32.02-1.19.23-1.19.23zm8.299 2.27s-.49-1.8-2.44-2.28c0 0-.57-.14-1.17-.22 0 0-2.18 2.81-1.12 13.43.01.07.06.08.06.08.07.03.1-.03.1-.03.72-1.03 3.9-5.76 4.55-8.64 0 0 .36-1.4.02-2.34zm-2.92 13.07s-.07 0-.09.05c0 0-.01.07.03.1.7.51 2.85 2 3.88 2.3 0 0 .16.05.43.06h.14c.69-.02 1.9-.37 3-2.26l-7.4-.25zm7.83-8.41c.14-2.06-1.94-3.97-1.94-3.98 0 0-3.85 4.66-6.67 10.8 0 0-.03.08.02.13l.04.01h.06c1.06-.53 5.46-2.77 7.28-4.54 0 0 1.15-.93 1.21-2.42zm1.52 2.14s-6.28 3.37-9.52 5.55c0 0-.05.04-.03.11 0 0 .03.06.07.06 1.16 0 5.56 0 5.67-.02 0 0 .57-.02 1.27-.29 0 0 1.56-.5 2.37-2.27 0 0 .73-1.45.17-3.14z'

/**
 * Huawei brand red, rgb(207, 10, 44).
 *
 * A literal rather than a theme token: the theme's alias set carries no brand
 * or danger color (checked — no `danger`/`error`/`critical` alias exists), so
 * there is nothing to reference and the value does not follow light/dark. It
 * is the brand mark's own color, so it is meant to stay fixed.
 */
const HUAWEI_RED = 'rgb(207, 10, 44)'

/**
 * Render the current account hint, or a setup prompt when credentials are
 * absent. The hooks-compartment subscription keeps the chip live: saving
 * credentials in Settings publishes a new snapshot through the shared store,
 * and the chip updates in place without a remount — the prompt disappears
 * the moment a hint lands.
 *
 * A layout effect promotes the host dock container (the parent element) to
 * `display:flex; justify-content:space-between` so this chip shares a row
 * with ContextMeter instead of stacking above it. The effect restores the
 * original display on cleanup so it never leaks into other dock entries.
 */
export function AishellAccountHint(props: AishellAccountHintProps): ReactNode {
  const status = props.useCredentials(snapshot => snapshot)
  const hint = status.accessKeyIdHint
  const configured = Boolean(hint)
  const t = props.t
  // `undefined` until the first read lands, and again if the read failed: the
  // button then renders disabled rather than showing a mode nobody confirmed.
  const [mode, setMode] = useState<PermissionMode | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  // Read the real mode on mount. The server owns it; this component only
  // reflects it. A failure leaves it undefined, which the button surfaces.
  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const response = await fetch(PERMISSION_ROUTE)
        const body = await response.json() as { ok?: boolean; mode?: PermissionMode }
        if (live && body.ok === true && (body.mode === 'read_only' || body.mode === 'read_write')) {
          setMode(body.mode)
        }
      } catch {
        // Leave the mode unknown — the button reports it as unavailable.
      }
    })()
    return () => { live = false }
  }, [])

  const toggle = async (): Promise<void> => {
    if (mode === undefined || busy) return
    const next: PermissionMode = mode === 'read_only' ? 'read_write' : 'read_only'
    setBusy(true)
    try {
      const response = await fetch(PERMISSION_ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: next }),
      })
      const body = await response.json() as { ok?: boolean; mode?: PermissionMode }
      if (body.ok === true && (body.mode === 'read_only' || body.mode === 'read_write')) {
        setMode(body.mode)
      }
    } catch {
      // The mode did not change; leave the button showing what it had.
    } finally {
      setBusy(false)
    }
  }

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

  const pillStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    flex: 'none',
    padding: '1px 8px',
    fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
    background: 'transparent',
    border: 'none',
    borderRadius: 24,
    cursor: 'pointer',
    userSelect: 'none',
    whiteSpace: 'nowrap',
  }

  return (
    <div ref={ref} style={{ display: 'inline-flex', alignItems: 'center', gap: 0, marginLeft: 'auto', flex: 'none' }}>
      {/* Logo + account name — click opens Settings */}
      <div
        className={CHIP_CLASS}
        role="button"
        tabIndex={0}
        aria-label={configured ? hint : t('account.unconfigured')}
        onClick={openSettings}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSettings() } }}
        style={{
          ...pillStyle,
          color: configured
            ? 'var(--dsw-alias-label-tertiary)'
            : 'var(--dsw-alias-state-warn-label)',
          maxWidth: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
        title={configured ? hint : t('account.unconfigured')}
      >
        <svg
          aria-hidden
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="currentColor"
          style={{
            // Brand red when credentials are configured, warning colour when
            // not — this mark reports whether credentials are set, so it must
            // not borrow the green/amber pair the mode button uses to report
            // severity. Two different questions, two different palettes.
            color: configured ? HUAWEI_RED : 'var(--dsw-alias-state-warn-label)',
            flex: 'none',
          }}
        >
          <path d={HUAWEI_LOGO_PATH} />
        </svg>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {configured ? hint : t('account.unconfigured')}
        </span>
      </div>
      {configured && (
        <button
          type="button"
          className={CHIP_CLASS}
          onClick={() => { void toggle() }}
          disabled={mode === undefined || busy}
          // The label names the action, not the current state — the visible
          // text already says which mode is in effect. It also has to stay
          // correct while the mode is unknown: `disabled` removes the button
          // from the tab order, so this string is what a screen reader
          // announces, and "read-only" would be a claim nothing verified.
          aria-label={mode === 'read_write' ? t('mode.switchToReadonly') : t('mode.switchToReadwrite')}
          style={{
            ...pillStyle,
            color: mode === undefined
              ? 'var(--dsw-alias-label-tertiary)'
              : mode === 'read_only'
                ? 'var(--dsw-alias-state-success-primary)'
                : 'var(--dsw-alias-state-warn-label)',
            opacity: mode === undefined || busy ? 0.6 : 1,
            cursor: mode === undefined || busy ? 'default' : 'pointer',
          }}
          title={
            mode === undefined
              ? t('mode.unavailable.hint')
              : mode === 'read_only'
                ? t('mode.readonly.hint')
                : t('mode.readwrite.hint')
          }
        >
          {mode === undefined
            ? t('mode.unavailable')
            : mode === 'read_only'
              ? t('mode.readonly')
              : t('mode.readwrite')}
        </button>
      )}
    </div>
  )
}
