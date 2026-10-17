/**
 * The credential form — the one surface where credentials are entered.
 *
 * A masked AK/SK form rendered into `conversation.composer`, taking over the
 * input box the way the approval panel does. It appears two ways: when
 * ops-deploy reports the server is waiting for credentials (a tool call is
 * blocked on the answer), and when a credential chip opens it directly (the
 * former Settings section is gone; the chips and the blocked-call form are now
 * the same surface). Both submit through the same Host credential route — so
 * IAM verification, storage, and the account chip behave identically, and
 * there is one place where a credential is validated regardless of which door
 * it came in by.
 *
 * The two doors differ in one visible way each: the title (a blocked call
 * *requires* credentials; a chip click merely *configures* them), and how the
 * form ends — a request-owned form is taken down by the Host once the request
 * resolves, while a manually-opened one closes itself after a successful save
 * (the chip flipping to the account name is the confirmation, so no "saved"
 * banner is needed) or when the person dismisses it.
 *
 * ## Why the composer and not a modal
 *
 * The blocked-call form belongs where the person's attention already is and
 * where they act: the composer. It is the same seat the approval panel uses
 * for the same reason — an out-of-band request that must be answered before
 * work continues. The chip-opened form reuses that seat so there is one shape
 * to learn, not two (and the pending-interaction takeover works on the blank
 * New-Session page exactly as it does mid-conversation).
 *
 * ## Why masked inputs are not optional
 *
 * A secret key typed into a plain field is a secret on screen — in a
 * screenshot, a screen-share, or over a shoulder. `type="password"` is the
 * whole reason this form exists instead of reusing the question composer, whose
 * free-text field is a plain `<textarea>`.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/CredentialRequestForm
 */

import { useState, type ReactNode } from 'react'
// Type-only: pulls the Conversation slot contracts this component's props are
// typed against.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: merges this domain's interaction into SessionPendingInteractionMap,
// so the chain's owner props type the pending interaction back to us.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { InjectFace, PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: merges the `aishell` key into LocaleNamespaceMap.
import type {} from './locales.ts'
import { CREDENTIAL_URL, type CredentialStatus, type SaveVerdict } from './credential-status.ts'
import type { CredentialFormInteraction } from './CredentialFormInteraction.ts'

// Publish the interaction's own type into the session-status union the
// composer chain's owner props carry: `pendingInteraction` reaches this
// component type-erased otherwise, and the manual marker is how the form
// tells its two doors apart (title and cancel semantics follow it).
declare module '@deepseek-ai/dsh-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    'aishell-credential-form': CredentialFormInteraction
  }
}

/** Injected handle bound in apply(). */
export interface CredentialRequestFormInjected {
  hooks: {
    /** Credential presence + account hint, rebound by the renderer as useCredentials. */
    credentials: SnapshotStore<CredentialStatus>
  }
  /** Store AK/SK/SecurityToken through the Host credential route. */
  save: (accessKeyId: string, secretAccessKey: string, securityToken?: string) => Promise<SaveVerdict>
  /**
   * Clear both credential stores (local + MCP server copy).
   *
   * Only invoked from the clear button, which renders only when credentials
   * already exist — there is nothing to clear otherwise.
   */
  clear: () => Promise<SaveVerdict>
  /** Tell the Host the form is done, so the waiting tool call can resume or fail. */
  dismiss: () => void
  /** Close a manually-opened form. A no-op when a Host request owns the form. */
  closeManual: () => void
}

/** Full component props: composer owner share + locale seat + inject face. */
export type CredentialRequestFormProps =
  & PropsRuntime<'conversation.composer'>
  & PropsLocale<'aishell'>
  & InjectFace<CredentialRequestFormInjected>

/**
 * The masked credential form.
 *
 * Submitting saves through the Host route; the Host then tells the waiting tool
 * call there is now a credential, and clears the pending flag this component
 * renders from — so a successful submit does not need to unmount itself. A
 * manually-opened form has no request behind it, so it closes itself after a
 * successful save (the chip flipping to the account name is the feedback).
 */
export function CredentialRequestForm(props: CredentialRequestFormProps): ReactNode {
  const t = props.t
  const { save, clear, dismiss, closeManual } = props
  const status = props.useCredentials(snapshot => snapshot)
  const [ak, setAk] = useState('')
  const [sk, setSk] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  // Which door the form came in by decides the title and the ending. The
  // renderer hands every composer-chain entry the pendingInteraction it
  // selected on — for this entry, the interaction the visibility state
  // machine published. Its `manual` marker is set by the chip path and
  // cleared when a Host request takes the form over.
  const pending = props.pendingInteraction
  const manual = pending?.manual === true

  const onSubmit = async (event: { preventDefault: () => void }): Promise<void> => {
    event.preventDefault()
    setSaving(true)
    setError(undefined)
    try {
      const verdict = await save(ak, sk, token === '' ? undefined : token)
      if (!verdict.ok) {
        setError(verdict.error ?? t('form.failed'))
        return
      }
      // Saved. Clearing the fields keeps a rejected secret out of the DOM for
      // the moment between the Host's answer and this form unmounting.
      setAk(''); setSk(''); setToken('')
      // A manually-opened form has served its purpose the moment the chip can
      // show the account name; the request-owned one is taken down by the
      // Host's own sync (the credential save clears the waiting session).
      if (manual) closeManual()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const onClear = async (): Promise<void> => {
    setClearing(true)
    setError(undefined)
    try {
      const verdict = await clear()
      if (!verdict.ok) setError(verdict.error ?? t('form.clear.failed'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setClearing(false)
    }
  }

  const onCancel = (): void => {
    // The cancel button's meaning follows the door: a request-owned form
    // declines the request (the Host fails the blocked call with a readable
    // message); a manual one simply puts the ordinary composer back.
    if (manual) { closeManual(); return }
    dismiss()
  }

  const fieldStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 }
  const labelStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 10,
    fontSize: 12,
    lineHeight: '18px',
    fontWeight: 500,
    color: 'var(--dsw-alias-label-secondary)',
  }
  const inputStyle: React.CSSProperties = {
    boxSizing: 'border-box',
    width: '100%',
    height: 32,
    padding: '0 10px',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: 8,
    font: 'inherit',
    fontSize: 14,
    lineHeight: '22px',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
  }
  const buttonStyle = (disabled: boolean): React.CSSProperties => ({
    height: 32,
    padding: '0 14px',
    border: 'none',
    borderRadius: 8,
    font: 'inherit',
    fontSize: 14,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.5 : 1,
  })

  const busy = saving || clearing
  const disabled = busy || !ak || !sk
  // The clear button exists only when there is something to clear — the same
  // condition the settings section used. A form opened because nothing is
  // stored would otherwise show a clear button that can only ever fail.
  const hasCredentials = status.hasAccessKey || status.hasSecretKey

  return (
    <div
      role="group"
      aria-label={t(manual ? 'form.title.manual' : 'form.title')}
      style={{
        padding: '6px calc(var(--dsh-composer-side-clearance) + 16px) 10px',
        display: 'flex',
        justifyContent: 'center',
      }}
    >
      <form
        onSubmit={onSubmit}
        style={{
          width: '100%',
          maxWidth: 'var(--dsh-chat-content-width)',
          background: 'var(--dsw-specific-input-major)',
          boxShadow: 'var(--dsw-elevation-panel)',
          border: '0.5px solid var(--dsw-alias-border-l2-darkmode-thin)',
          borderRadius: 20,
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 14, fontWeight: 500, lineHeight: '22px' }}>
            {t(manual ? 'form.title.manual' : 'form.title')}
          </span>
          <span style={{ fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
            {t('section.credentials.hint.prefix')}{' '}
            <a
              href={CREDENTIAL_URL}
              target="_blank"
              rel="noreferrer noopener"
              style={{ color: 'var(--dsw-alias-button-primary-fill)', textDecoration: 'underline' }}
            >
              {t('section.credentials.hint.link')}
            </a>{' '}
            {t('section.credentials.hint.suffix')}
          </span>
        </div>

        <div style={fieldStyle}>
          <span style={labelStyle}>
            {t('section.field.accessKey')}
            {status.accessKeyIdHint && (
              <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontWeight: 400 }}>
                ({status.accessKeyIdHint})
              </span>
            )}
          </span>
          <input type="password" value={ak} onChange={e => setAk(e.target.value)}
            style={inputStyle} placeholder={t('section.field.accessKey.placeholder')}
            aria-label={t('section.field.accessKey')} autoComplete="off" autoFocus />
        </div>
        <div style={fieldStyle}>
          <span style={labelStyle}>{t('section.field.secretKey')}</span>
          <input type="password" value={sk} onChange={e => setSk(e.target.value)}
            style={inputStyle} placeholder={t('section.field.secretKey.placeholder')}
            aria-label={t('section.field.secretKey')} autoComplete="off" />
        </div>
        <div style={fieldStyle}>
          <span style={labelStyle}>{t('section.field.token')}</span>
          <input type="password" value={token} onChange={e => setToken(e.target.value)}
            style={inputStyle} placeholder={t('section.field.token.placeholder')}
            aria-label={t('section.field.token')} autoComplete="off" />
        </div>

        {error !== undefined && (
          <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>
            {error}
          </p>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" disabled={disabled}
            style={{
              ...buttonStyle(disabled),
              background: 'var(--dsw-alias-button-primary-fill)',
              color: 'var(--dsw-alias-label-primary-foreground)',
            }}>
            {saving ? t('section.credentials.saving') : t('form.submit')}
          </button>
          <button type="button" onClick={onCancel} disabled={busy}
            style={{
              ...buttonStyle(busy),
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary)',
              border: '0.5px solid var(--dsw-alias-border-l4)',
            }}>
            {t('form.dismiss')}
          </button>
          {hasCredentials && (
            <button type="button" onClick={() => { void onClear() }} disabled={busy}
              style={{
                ...buttonStyle(busy),
                background: 'transparent',
                color: 'var(--dsw-alias-label-primary)',
                border: '0.5px solid var(--dsw-alias-border-l4)',
                marginLeft: 'auto',
              }}>
              {clearing ? t('form.clearing') : t('form.clear')}
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
