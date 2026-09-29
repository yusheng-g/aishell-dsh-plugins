/**
 * AI Shell credentials settings section.
 *
 * Renders three password inputs (Access Key ID, Secret Access Key, optional
 * Security Token) with a save button. Presence of already-stored credentials
 * and the Host's verification verdict arrive through the `credentials` hooks
 * compartment (values never cross the wire — secrets are redacted, and the
 * Host clears them from the config after transferring to the credential
 * store). Save commits the plaintext and polls the status snapshot until the
 * Host's IAM verification writes its verdict: the account-name hint on
 * success, `lastError` on failure.
 */

import { useState, type ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section'
// entry) this component's props are typed against.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

/** Credential presence descriptor (values never cross the wire). */
export interface CredentialStatus {
  readonly hasAccessKey: boolean
  readonly hasSecretKey: boolean
  readonly hasSecurityToken: boolean
  readonly accessKeyIdHint: string
  readonly lastError: string
}

/**
 * Poll loadStatus until the Host verification writes a verdict — the hint
 * changes (verify success writes the account name) or `lastError` is set
 * (verify failure). We track the pre-save hint so an update to already-stored
 * credentials is detected by the hint changing, not by `hasAccessKey`
 * (which stays true throughout an update). Times out after 10s.
 */
async function waitForVerdict(
  loadStatus: (() => CredentialStatus) | undefined,
  prevHint: string,
): Promise<CredentialStatus | undefined> {
  if (!loadStatus) return undefined
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const s = loadStatus()
    if (s.lastError) return s
    if (s.accessKeyIdHint !== prevHint) return s
    await new Promise((r) => setTimeout(r, 300))
  }
  return loadStatus()
}

/** Injected callbacks bound in apply() and spread as props by the renderer. */
export interface AishellCredentialsInjected {
  hooks: {
    /** Credential presence + verification verdict, rebound by the renderer as useCredentials. */
    credentials: SnapshotStore<CredentialStatus>
  }
  /** Current status snapshot; polled after save until the Host verification writes its verdict. */
  loadStatus: () => CredentialStatus
  /** Save AK/SK/SecurityToken to the Host entry config (Host verifies, then transfers them to the credential store). */
  save: (accessKeyId: string, secretAccessKey: string, securityToken?: string) => Promise<void>
  /** Clear all credentials from the credential store. */
  clear: () => Promise<void>
}

/** Full component props: section owner share + inject face. */
export type AishellCredentialsSectionProps =
  & PropsRuntime<'settings.section'>
  & InjectFace<AishellCredentialsInjected>

/** Render the credentials form. */
export function AishellCredentialsSection(props: AishellCredentialsSectionProps): ReactNode {
  const { save, clear, loadStatus } = props
  const status = props.useCredentials(snapshot => snapshot)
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
      // save() commits the plaintext to the entry config and returns
      // immediately — the Host verifies against IAM asynchronously. Poll
      // loadStatus until the Host writes a verdict (hint change on success,
      // lastError on failure), with a timeout.
      await save(ak, sk, token || undefined)
      setAk(''); setSk(''); setToken('')
      const verdict = await waitForVerdict(loadStatus, status.accessKeyIdHint)
      if (verdict?.lastError) {
        setError(verdict.lastError)
      } else {
        setSaved(true)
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
      await clear()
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
          Huawei Cloud AI Shell settings.
        </p>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, borderTop: '0.5px solid var(--dsw-alias-border-l4)', paddingTop: 12 }}>
        <div>
          <h3 style={{ margin: '0 0 4px', fontSize: 14, lineHeight: '20px', fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' }}>
            Credentials
          </h3>
          <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
            Huawei Cloud Credentials. Verified against IAM, stored in the OS keyring.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 12, fontSize: 12, lineHeight: '18px' }}>
          <span style={{ color: status.hasAccessKey ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-tertiary)' }}>
            {status.hasAccessKey ? '●' : '○'} Access Key
          </span>
          <span style={{ color: status.hasSecretKey ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-tertiary)' }}>
            {status.hasSecretKey ? '●' : '○'} Secret Key
          </span>
          <span style={{ color: status.hasSecurityToken ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-tertiary)' }}>
            {status.hasSecurityToken ? '●' : '○'} Security Token
          </span>
        </div>
        {status.accessKeyIdHint && (
          <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }}>
            Signed in as {status.accessKeyIdHint}
          </p>
        )}

        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={fieldStyle}>
            <span style={labelStyle}>Access Key</span>
            <input type="password" value={ak} onChange={e => setAk(e.target.value)}
              style={inputStyle} placeholder="HPUAQB..." autoComplete="off" />
          </div>
          <div style={fieldStyle}>
            <span style={labelStyle}>Secret Key</span>
            <input type="password" value={sk} onChange={e => setSk(e.target.value)}
              style={inputStyle} placeholder="••••••••" autoComplete="off" />
          </div>
          <div style={fieldStyle}>
            <span style={labelStyle}>Security Token (optional)</span>
            <input type="password" value={token} onChange={e => setToken(e.target.value)}
              style={inputStyle} placeholder="temporary token" autoComplete="off" />
          </div>

          {error && <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>{error}</p>}
          {saved && <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-success-primary)' }}>Verified and saved to keyring.</p>}

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" disabled={saving || !ak || !sk}
              style={{ ...primaryButtonStyle, opacity: (saving || !ak || !sk) ? 0.5 : 1, cursor: (saving || !ak || !sk) ? 'default' : 'pointer' }}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            {(status.hasAccessKey || status.hasSecretKey) && (
              <button type="button" onClick={onClear} disabled={saving}
                style={{ ...secondaryButtonStyle, opacity: saving ? 0.5 : 1, cursor: saving ? 'default' : 'pointer' }}>
                Clear
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
