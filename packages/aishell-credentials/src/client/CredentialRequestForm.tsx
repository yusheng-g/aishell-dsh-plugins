/**
 * The credential form, shown when the MCP server asks for credentials.
 *
 * A masked AK/SK form rendered into `conversation.composer`, taking over the
 * input box the way the approval panel does. It appears when ops-deploy reports
 * the server is waiting for credentials, and submits through the same Host
 * credential route the Settings section uses — so IAM verification, storage,
 * and the account chip all behave identically, and there is one place where a
 * credential is validated regardless of which surface collected it.
 *
 * ## Why the composer and not a modal
 *
 * The tool call is blocked on this answer, so the form belongs where the
 * person's attention already is and where they act: the composer. It is the
 * same seat the approval panel uses for the same reason — an out-of-band
 * request that must be answered before work continues.
 *
 * ## Why masked inputs are not optional
 *
 * A secret key typed into a plain field is a secret on screen — in a
 * screenshot, a screen-share, or over a shoulder. `type="password"` is the
 * whole reason this form exists instead of reusing the question composer, whose
 * free-text field is a plain `<textarea>`.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials/client/CredentialRequestForm
 */

import { useState, type ReactNode } from 'react'
// Type-only: pulls the Conversation slot contracts this component's props are
// typed against.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: merges the `aishell` key into LocaleNamespaceMap.
import type {} from './locales.ts'
import type { SaveVerdict } from './AishellCredentialsSection.tsx'
import { CREDENTIAL_URL } from './AishellCredentialsSection.tsx'

/** Injected handle bound in apply(). */
export interface CredentialRequestFormInjected {
  /** Store AK/SK/SecurityToken through the Host credential route. */
  save: (accessKeyId: string, secretAccessKey: string, securityToken?: string) => Promise<SaveVerdict>
  /** Tell the Host the form is done, so the waiting tool call can resume or fail. */
  dismiss: () => void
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
 * renders from — so a successful submit does not need to unmount itself.
 */
export function CredentialRequestForm(props: CredentialRequestFormProps): ReactNode {
  const t = props.t
  const { save, dismiss } = props
  const [ak, setAk] = useState('')
  const [sk, setSk] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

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
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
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

  const disabled = saving || !ak || !sk

  return (
    <div
      role="group"
      aria-label={t('form.title')}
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
          <span style={{ fontSize: 14, fontWeight: 500, lineHeight: '22px' }}>{t('form.title')}</span>
          {/*
            The same guidance the Settings section shows, down to the link: the
            two surfaces collect the same credential, so they must send the
            person to the same place to get one. Built from the same three keys
            rather than a fresh sentence, so the copy cannot drift.
          */}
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
          <span style={labelStyle}>{t('section.field.accessKey')}</span>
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
          <button type="button" onClick={dismiss} disabled={saving}
            style={{
              ...buttonStyle(saving),
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary)',
              border: '0.5px solid var(--dsw-alias-border-l4)',
            }}>
            {t('form.dismiss')}
          </button>
        </div>
      </form>
    </div>
  )
}
