/**
 * AI Shell credentials settings section.
 *
 * Renders three password inputs (Access Key ID, Secret Access Key, optional
 * Security Token) with a save button. The plaintext goes straight to the
 * Host's authenticated credential route, which verifies it against Huawei
 * Cloud IAM and transfers it into the credential store; the route answers with
 * the verdict in that same round trip, so no polling is needed. Presence of
 * already-stored credentials arrives through the `credentials` hooks
 * compartment as the Host-written non-secret fields — values never cross the
 * wire in either direction.
 */

import { useState, type ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section'
// entry) this component's props are typed against.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: merges the `aishell` key into LocaleNamespaceMap.
import type {} from './locales.ts'

/** Credential presence descriptor (values never cross the wire). */
export interface CredentialStatus {
  readonly hasAccessKey: boolean
  readonly hasSecretKey: boolean
  readonly hasSecurityToken: boolean
  readonly accessKeyIdHint: string
  readonly lastError: string
}

/** Verdict the Host credential route returns for a save or clear. */
export interface SaveVerdict {
  readonly ok: boolean
  /** Verified account name; present only on success. */
  readonly accountName?: string
  /** User-readable failure; present only on rejection. */
  readonly error?: string
}

/** Injected callbacks bound in apply() and spread as props by the renderer. */
export interface AishellCredentialsInjected {
  hooks: {
    /** Credential presence + verification verdict, rebound by the renderer as useCredentials. */
    credentials: SnapshotStore<CredentialStatus>
  }
  /** Translator bound to the `aishell` namespace. */
  t: TranslateNS<'aishell'>
  /** Store AK/SK/SecurityToken through the Host credential route (Host verifies against IAM, then transfers to the credential store). */
  save: (accessKeyId: string, secretAccessKey: string, securityToken?: string) => Promise<SaveVerdict>
  /** Clear all credentials from the credential store. */
  clear: () => Promise<SaveVerdict>
}

/** Full component props: section owner share + locale seat + inject face. */
export type AishellCredentialsSectionProps =
  & PropsRuntime<'settings.section'>
  & PropsLocale<'aishell'>
  & InjectFace<AishellCredentialsInjected>

/**
 * Where a user obtains credentials.
 *
 * API Explorer's page for `CreateTemporaryAccessKeyByToken` — the operation
 * that mints a temporary AK/SK/security-token triple from an IAM token. Linked
 * from the form because the alternative, a permanent access key created in "My
 * Credentials", has no expiry and cannot be scoped down; steering users to the
 * temporary kind is the point of showing this at all.
 *
 * Not fetched or validated at build time: it is a console URL whose content
 * changes independently of this plugin, and a stale check would be worse than
 * none.
 */
export const CREDENTIAL_URL =
  'https://console.huaweicloud.com/apiexplorer/#/openapi/IAM/doc?version=v3&api=CreateTemporaryAccessKeyByToken'

/**
 * Status dot for one field label.
 *
 * Filled and green when the field is stored, hollow and muted when it is not.
 * The glyph carries the state as well as the colour, so it survives a
 * colour-blind reader and a screenshot.
 */
function StatusDot({ present }: { readonly present: boolean }): ReactNode {
  return (
    <span
      aria-hidden
      style={{
        color: present ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-quaternary)',
        flex: 'none',
      }}
    >
      {present ? '●' : '○'}
    </span>
  )
}

/** Render the credentials form. */
export function AishellCredentialsSection(props: AishellCredentialsSectionProps): ReactNode {
  const { save, clear } = props
  const status = props.useCredentials(snapshot => snapshot)
  const t = props.t
  const [ak, setAk] = useState('')
  const [sk, setSk] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [saved, setSaved] = useState(false)

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!ak || !sk) { setError('Access Key and Secret Key are required'); return }
    setSaving(true); setError(undefined); setSaved(false)
    try {
      // The route verifies against IAM before storing, so its verdict is the
      // whole answer: a rejection stored nothing and left the keyring as it was.
      const verdict = await save(ak, sk, token || undefined)
      if (verdict.ok) {
        setAk(''); setSk(''); setToken('')
        setSaved(true)
      } else {
        setError(verdict.error ?? '凭据保存失败')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const onClear = async (): Promise<void> => {
    setSaving(true); setError(undefined)
    try {
      const verdict = await clear()
      if (!verdict.ok) setError(verdict.error ?? '清除凭据失败')
      else setSaved(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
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
  const labelStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 10,
    fontSize: 12,
    lineHeight: '18px',
    fontWeight: 500,
    color: 'var(--dsw-alias-label-secondary)',
  }
  const fieldStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  }
  // One line explaining what the field holds. The label alone does not say
  // that AK and SK are stored as a pair, which is the rule a user is most
  // likely to trip over.
  const hintStyle: React.CSSProperties = {
    fontSize: 11,
    lineHeight: '16px',
    color: 'var(--dsw-alias-label-quaternary)',
  }
  const primaryButtonStyle: React.CSSProperties = {
    background: 'var(--dsw-alias-button-primary-fill)',
    color: 'var(--dsw-alias-label-primary-foreground)',
    border: 'none',
    borderRadius: 8,
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  }
  const secondaryButtonStyle: React.CSSProperties = {
    border: '0.5px solid var(--dsw-alias-border-l3)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    borderRadius: 8,
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 720, color: 'var(--dsw-alias-label-primary)' }}>
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 16, lineHeight: '24px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' }}>
          AI Shell
        </h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-tertiary)' }}>
          {t('section.settings.summary')}
        </p>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, borderTop: '0.5px solid var(--dsw-alias-border-l4)', paddingTop: 12 }}>
        <div>
          <h3 style={{ margin: '0 0 4px', fontSize: 14, lineHeight: '20px', fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' }}>
            {t('section.credentials.title')}
          </h3>
          <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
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
          </p>
        </div>

        {/*
          Field status lives on each field's own label rather than in a
          separate summary row. The old row said "● Access Key ● Secret Key
          ● Security Token / Signed in as X" and then the form repeated all
          three labels directly underneath — the same words twice, with the
          account name stranded on a line of its own. The dot belongs where
          the field is.
        */}
        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={fieldStyle}>
            <span style={labelStyle}>
              <StatusDot present={status.hasAccessKey} />
              {t('section.field.accessKey')}
              {status.accessKeyIdHint && (
                <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontWeight: 400 }}>
                  ({status.accessKeyIdHint})
                </span>
              )}
            </span>
            <input type="password" value={ak} onChange={e => setAk(e.target.value)}
              style={inputStyle} placeholder={t('section.field.accessKey.placeholder')}
              aria-label={t('section.field.accessKey')} autoComplete="off" />
            <span style={hintStyle}>{t('section.field.accessKey.hint')}</span>
          </div>
          <div style={fieldStyle}>
            <span style={labelStyle}>
              <StatusDot present={status.hasSecretKey} />
              {t('section.field.secretKey')}
            </span>
            <input type="password" value={sk} onChange={e => setSk(e.target.value)}
              style={inputStyle} placeholder={t('section.field.secretKey.placeholder')}
              aria-label={t('section.field.secretKey')} autoComplete="off" />
            <span style={hintStyle}>{t('section.field.secretKey.hint')}</span>
          </div>
          <div style={fieldStyle}>
            <span style={labelStyle}>
              <StatusDot present={status.hasSecurityToken} />
              {t('section.field.token')}
            </span>
            <input type="password" value={token} onChange={e => setToken(e.target.value)}
              style={inputStyle} placeholder={t('section.field.token.placeholder')}
              aria-label={t('section.field.token')} autoComplete="off" />
            <span style={hintStyle}>{t('section.field.token.hint')}</span>
          </div>

          {error && <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>{error}</p>}
          {saved && <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-success-primary)' }}>{t('section.credentials.saved')}</p>}

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" disabled={saving || !ak || !sk}
              style={{ ...primaryButtonStyle, opacity: (saving || !ak || !sk) ? 0.5 : 1, cursor: (saving || !ak || !sk) ? 'default' : 'pointer' }}>
              {saving ? t('section.credentials.saving') : t('section.credentials.save')}
            </button>
            {(status.hasAccessKey || status.hasSecretKey) && (
              <button type="button" onClick={onClear} disabled={saving}
                style={{ ...secondaryButtonStyle, opacity: saving ? 0.5 : 1, cursor: saving ? 'default' : 'pointer' }}>
                {t('section.credentials.clear')}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
