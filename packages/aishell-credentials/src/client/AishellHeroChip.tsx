/**
 * Compact account + permission chip for the New-Session hero.
 *
 * The composer chip lives under the input bar, which DSH does not render until
 * a session exists — its slot is guarded by `variant === "composer" && input
 * !== undefined && sessionId !== undefined`. A New Session therefore showed
 * neither the account nor the permission mode, which are exactly the two facts
 * worth checking before sending the first message.
 *
 * This renders into `conversation.input.dock`, the band between the hero
 * workspace row and the input card. That band is a `list` slot, chosen over
 * the hero row's `single` seats precisely because both of those are held by
 * official occupants on 0.2.1-alpha.1 — ui-workspace's WorkspacePicker in
 * `conversation.hero.workspace` (shadowing it by `priority: -1` is what
 * silently killed the workspace menu) and ui-agent-preset's seat in
 * `conversation.hero.agentPreset`. A `list` entry composes beside the others
 * (the TodoPanel precedent) instead of competing for a seat, so it cannot
 * collide with an occupant however the base evolves.
 *
 * The dock band renders in BOTH the hero and the session composer (it only
 * needs a live input zone), while the composer-dock chip covers the session
 * posture — so this entry gates itself on `session.blank` and renders nothing
 * once a conversation exists, keeping exactly one chip on screen at a time.
 *
 * ## Relationship to the composer chip
 *
 * Both chips report the same two facts — which account the session is signed
 * as, and whether mutations are allowed — and a person should not have to
 * learn two shapes. They carry the same mark, the same colour pair, and the
 * same two affordances (open Settings, toggle the mode); they differ only in
 * the width each surface affords, which is why this chip clamps the
 * account name with `maxWidth` instead of letting it run to the row's edge.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/AishellHeroChip
 */

import { type ReactNode } from 'react'
// Type-only: pulls the Conversation slot contracts this component's props are
// typed against.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: merges the `aishell` key into LocaleNamespaceMap.
import type {} from './locales.ts'
import type { CredentialStatus } from './credential-status.ts'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { usePermissionMode } from './permission-mode.ts'
import { CHIP_CLASS, HUAWEI_LOGO_PATH, HUAWEI_RED, ensureChipStyles } from './huawei-mark.ts'
import { openSettings } from './open-settings.ts'

// Inject the shared hover/focus rule once at module load. Both chips call
// this; the id guard inside makes the second call a no-op.
ensureChipStyles()

/** Injected handle bound in apply(). */
export interface AishellHeroChipInjected {
  hooks: {
    /** Credential presence + account hint, rebound by the renderer as useCredentials. */
    credentials: SnapshotStore<CredentialStatus>
  }
}

/** Full component props: slot owner share + locale seat + inject face. */
export type AishellHeroChipProps =
  & PropsRuntime<'conversation.input.dock'>
  & PropsLocale<'aishell'>
  & InjectFace<AishellHeroChipInjected>

export function AishellHeroChip(props: AishellHeroChipProps): ReactNode {
  // Every hook runs on every render, BEFORE the blank early-return below:
  // `blank` flips to false when the first turn is accepted, and a render that
  // skips hooks React already counted (React error #300) would crash the
  // whole dock band — the crash the first end-to-end run caught.
  const blank = props.useSession(session => session.blank)
  const status = props.useCredentials(snapshot => snapshot)
  const { mode, busy, toggle } = usePermissionMode()
  const t = props.t
  const configured = Boolean(status.accessKeyIdHint)

  // One chip at a time: the composer dock chip (AishellAccountHint) covers the
  // session posture, so this entry renders only while the session is still
  // blank — the New-Session state it exists for. When `blank` flips, the hero
  // layout itself gives way to the docked composer, and the dock entry here
  // renders nothing.
  if (!blank) return null

  // Every control on both chips is a real <button>, which brings the keyboard
  // activation, focus ring and disabled semantics with it. These resets undo
  // the browser's default button chrome once, here, instead of being repeated
  // per element.
  const pillStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    flex: 'none',
    padding: '1px 8px',
    font: 'inherit',
    fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
    lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
    background: 'transparent',
    border: 'none',
    borderRadius: 24,
    cursor: 'pointer',
    userSelect: 'none',
    whiteSpace: 'nowrap',
  }

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        minWidth: 0,
        // The dock band is a column-flex child of the composer stack, one
        // row BELOW the hero workspace row — rendered as-is, the chip floats
        // alone on its own line (found on the real alpha.9: the row above
        // showed ~500px of trailing dead space and the chip hung at the far
        // right of a mostly-empty band above the input card). Visually the
        // chip belongs ON the workspace row's line, at its right end — the
        // posture it held before the 0.2.1-alpha.1 base made the row's two
        // single seats officially occupied. A negative top margin lifts the
        // chip out of its own band onto that line; the value couples to two
        // official constants: .heroWorkspaceRow's 28px height and the
        // hero-phase composer stack's 8px row gap, less 3px to center this
        // 22px pill in the 28px row. A base bump that changes either
        // constant drifts the chip a few pixels — caught by the dist's
        // layout verification, which measures the chip against the row.
        // marginRight matches the row's own trailing inset so the pill ends
        // where the row's content area ends.
        marginTop: -33,
        marginRight: 16,
        alignSelf: 'flex-end',
        flex: 'none',
      }}
    >
      {/* Mark + account name — click opens Settings, same affordance as the
          composer chip. */}
      <button
        type="button"
        className={CHIP_CLASS}
        aria-label={configured ? status.accessKeyIdHint : t('account.unconfigured')}
        onClick={openSettings}
        style={{
          ...pillStyle,
          color: configured ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-state-warn-label)',
          maxWidth: 220,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
        title={configured ? status.accessKeyIdHint : t('account.unconfigured')}
      >
        <svg
          aria-hidden
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="currentColor"
          style={{
            // Same mark and same colour as the composer chip: brand red once
            // credentials are configured, warning amber before. Nothing here
            // is a status dot — the mark is the brand, and the two chips
            // report the same state the same way.
            color: configured ? HUAWEI_RED : 'var(--dsw-alias-state-warn-label)',
            flex: 'none',
          }}
        >
          <path d={HUAWEI_LOGO_PATH} />
        </svg>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {configured ? status.accessKeyIdHint : t('account.unconfigured')}
        </span>
      </button>
      {configured && (
        <button
          type="button"
          onClick={() => { void toggle() }}
          disabled={mode === undefined || busy}
          aria-label={mode === 'read_write' ? t('mode.switchToReadonly') : t('mode.switchToReadwrite')}
          title={
            mode === undefined
              ? t('mode.unavailable.hint')
              : mode === 'read_only'
                ? t('mode.readonly.hint')
                : t('mode.readwrite.hint')
          }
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