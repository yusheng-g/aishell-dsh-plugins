/**
 * Compact account + permission chip for the New-Session hero row.
 *
 * The composer chip lives under the input bar, which DSH does not render until
 * a session exists — its slot is guarded by `variant === "composer" && input
 * !== undefined && sessionId !== undefined`. A New Session therefore showed
 * neither the account nor the permission mode, which are exactly the two facts
 * worth checking before sending the first message.
 *
 * This renders into `conversation.hero.workspace`, which sits in the hero row
 * beside the workspace picker and the agent-preset control: the row is the
 * New-Session settings row, and these are settings. DSH passes that slot the
 * workspace picker's props (`open`, `anchorRef`, `onPick`, `onClose`) because
 * a picker was the expected occupant; we ignore them, and nothing else
 * registers there in 0.2.0-rc.1 — the picker itself is a separate hardcoded
 * component (`WorkspaceChip`), not the slot.
 *
 * ## Relationship to the composer chip
 *
 * Both chips report the same two facts — which account the session is signed
 * as, and whether mutations are allowed — and a person should not have to
 * learn two shapes. They carry the same mark, the same colour pair, and the
 * same two affordances (open Settings, toggle the mode); they differ only in
 * the width each surface affords, which is why the hero chip clamps the
 * account name with `maxWidth` instead of letting it run to the row's edge.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials/client/AishellHeroChip
 */

import { type ReactNode } from 'react'
// Type-only: pulls the Conversation slot contracts this component's props are
// typed against.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: merges the `aishell` key into LocaleNamespaceMap.
import type {} from './locales.ts'
import type { CredentialStatus } from './AishellCredentialsSection.tsx'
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
  & PropsRuntime<'conversation.hero.workspace'>
  & PropsLocale<'aishell'>
  & InjectFace<AishellHeroChipInjected>

export function AishellHeroChip(props: AishellHeroChipProps): ReactNode {
  const status = props.useCredentials(snapshot => snapshot)
  const t = props.t
  const configured = Boolean(status.accessKeyIdHint)
  const { mode, busy, toggle } = usePermissionMode()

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
        // `order: 1` sorts this after the agent-preset control, which stays at
        // the flex default of 0 — the row is a plain flex container, so this
        // moves us past it without touching DSH's DOM. No `margin-left: auto`:
        // that would absorb all the leftover space and strand the chip at the
        // container's far edge, a long gap away from the control it follows.
        // The row's own 2px gap is the intended spacing.
        order: 1,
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