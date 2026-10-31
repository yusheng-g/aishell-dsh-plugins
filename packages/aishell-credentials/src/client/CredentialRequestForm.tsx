/**
 * The credential form — the one surface where credentials are entered.
 *
 * A masked AK/SK form rendered into `conversation.composer`, taking over the
 * input box the way the approval panel does. A credential chip opens it; that
 * is the only door, and the form is the only place a credential is entered.
 *
 * Submitting goes through the Host credential route, which verifies against IAM
 * and writes the store. The form closes itself after a successful save — the
 * chip flipping to the account name is the confirmation, so no "saved" banner
 * is needed — and closes when the person cancels.
 *
 * Nothing here ever receives the stored secret back: the form posts it and the
 * route answers with a verdict, so neither the browser nor the conversation
 * holds the credential afterwards.
 *
 * ## Why the composer and not a modal
 *
 * The form belongs where the person's attention already is and where they act:
 * the composer. It is the same seat the approval panel uses — a surface that
 * takes over the input box while something needs an answer. The takeover works
 * on the blank New-Session page exactly as it does mid-conversation.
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

import { useEffect, useRef, useState, type ReactNode } from 'react'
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
import type { BrowserLoginHandle } from './login-flow.ts'
import { openLoginWindow } from './login-flow.ts'
import { decodeOutcome } from '../login-status.ts'
import { afterClear, startPage } from './start-page.ts'
import { SPINNER_CLASS } from './spinner.ts'
import type { CredentialPrefill } from '../prefill.ts'
import type { CredentialFormInteraction } from './CredentialFormInteraction.ts'

// Publish the interaction's own type into the session-status union the
// composer chain's owner props carry: `pendingInteraction` reaches this
// component type-erased unless the interaction's shape is declared here.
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
    /** The last browser login's outcome, rebound as useLoginOutcome. */
    loginOutcome: SnapshotStore<string>
  }
  /** Store AK/SK/SecurityToken through the Host credential route. */
  save: (accessKeyId: string, secretAccessKey: string, securityToken?: string) => Promise<SaveVerdict>
  /**
   * Begin a browser login, if this deployment can complete one.
   *
   * Binds a listener on the host and proves this page can reach it. Resolves
   * `undefined` when it cannot — which is the ordinary answer when the browser
   * runs on a different machine from the host, and the case that hides this
   * entry entirely.
   *
   * The check is re-run every time the form opens: reachability changes with
   * VPNs, tunnels and taken ports, so a remembered answer would keep the entry
   * hidden after someone fixed their setup.
   *
   * @returns a started login, or `undefined` when the path is unavailable.
   */
  startBrowserLogin: () => Promise<BrowserLoginHandle | undefined>  /**
   * Values the host already has, to start the fields with.
   *
   * Fills the inputs; it does not submit, does not hide the form, and every
   * field stays editable. The point is to save the person copying three values
   * out of their shell — not to skip the form.
   */
  readPrefill: () => Promise<CredentialPrefill>
  /**
   * Clear the stored credentials.
   *
   * Only invoked from the clear button, which renders only when credentials
   * already exist — there is nothing to clear otherwise.
   */
  clear: () => Promise<SaveVerdict>
  /**
   * Withdraw the form after saving — restores the ordinary composer.
   *
   * Used by the success path, where there is nothing to decline.
   */
  close: () => void
  /**
   * Decline: withdraw the form and tell the host this request was refused.
   *
   * The difference matters. Without it the host cannot tell "the person said
   * no" from "the person has not answered", and a model whose call failed has
   * every reason to ask again until the turn ends.
   */
  cancel: () => void
}

/** Full component props: composer owner share + locale seat + inject face. */
export type CredentialRequestFormProps =
  & PropsRuntime<'conversation.composer'>
  & PropsLocale<'aishell'>
  & InjectFace<CredentialRequestFormInjected>

/**
 * The masked credential form.
 *
 * Submitting saves through the Host route; the form then closes itself, and the
 * chip flipping to the account name is the feedback that it worked. There is no
 * request behind an open form — a chip opened it — so nothing else takes it
 * down.
 */
export function CredentialRequestForm(props: CredentialRequestFormProps): ReactNode {
  const t = props.t
  const { save, clear, close, cancel } = props
  const status = props.useCredentials(snapshot => snapshot)
  const [ak, setAk] = useState('')
  const [sk, setSk] = useState('')
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  /**
   * Whether the fields were seeded from the environment.
   *
   * Shown so the person knows where the values came from — a credential that
   * silently appeared in a field is worse than an empty one, because they
   * cannot tell whether to trust it.
   */
  const [prefilled, setPrefilled] = useState(false)
  /**
   * The browser-login entry, once the host has started one and this page has
   * proved it can reach the listener.
   *
   * `undefined` while that is still being decided, and `null` once it is
   * decided against — the distinction matters, because "still checking" must
   * not render the entry and "cannot" must not either, but only one of them
   * resolves into it appearing.
   */
  const [browserLogin, setBrowserLogin] = useState<BrowserLoginHandle | null | undefined>(undefined)

  /**
   * Which page the card is on.
   *
   * `choose` is the first page: the browser entry, if this deployment has one,
   * and the way to the manual form. `manual` is the AK/SK form. `waiting` is a
   * browser login in flight.
   *
   * Where it opens depends on whether a credential is already stored — see
   * {@link startPage}. `undefined` is "not decided yet", and renders the card's
   * frame with neither page's body, which is what stops the fields appearing
   * and being replaced a moment later.
   */
  const [page, setPage] = useState<'choose' | 'manual' | 'waiting' | undefined>(undefined)

  /** Seconds left before the login can no longer complete; `undefined` when idle. */
  const [secondsLeft, setSecondsLeft] = useState<number | undefined>(undefined)

  /**
   * Whether a credential is already stored, as of this open.
   *
   * Read from the status the chips read, so the card and the chip agree about
   * whether there is anything to show. Captured by the probe effect below,
   * whose empty dependency list makes it the value at mount — "was there a
   * credential when this card opened", which is the question the first page
   * answers.
   */
  const hasCredentials = status.hasAccessKey || status.hasSecretKey

  /**
   * Whether the person has started filling the manual form.
   *
   * The probe is fast on the deployments this works on and slow on the ones it
   * does not, so its answer can arrive after someone has begun typing. When it
   * does, the choice page must not replace the form under their cursor.
   */
  const interacted = useRef(false)

  // Seed once, on open. `didPrefill` rather than a dependency: the form can
  // re-render as the person types, and a re-run would overwrite their edits.
  useEffect(() => {
    let live = true
    void props.readPrefill().then((prefill) => {
      const { accessKeyId, secretAccessKey } = prefill
      if (!live || accessKeyId === undefined || secretAccessKey === undefined) return
      // Only fills what is still empty, so a fast typist is never overwritten.
      setAk((current) => current === '' ? accessKeyId : current)
      setSk((current) => current === '' ? secretAccessKey : current)
      setToken((current) => current === '' ? (prefill.securityToken ?? '') : current)
      setPrefilled(true)
    }).catch(() => { /* no prefill is the ordinary case */ })
    return () => { live = false }
    // Runs once per mount: the interaction's key changes on reopen, which
    // remounts the component, so a fresh form re-reads and an edited one does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Ask whether the browser-login path works here, once per open. Deliberately
  // not cached: reachability depends on a VPN or a tunnel that may have been
  // set up since the last attempt.
  //
  // The same call settles which page the card opens on, because both come from
  // the same answer and doing them apart would show one then the other.
  useEffect(() => {
    let live = true
    // Captured at mount: the first page answers "did this card open onto a
    // credential that already exists", and the status can change while it is
    // open — a save, a login, a clear — without that changing where it opened.
    const alreadyConfigured = status.hasAccessKey || status.hasSecretKey
    void props.startBrowserLogin().then((handle) => {
      if (!live) {
        // The form closed while the probe was in flight. A listener is bound
        // on the host, so it has to be released — nothing else will.
        handle?.cancel()
        return
      }
      setBrowserLogin(handle ?? null)
      if (interacted.current) return
      // Which page to open on is a rule of its own — see `./start-page.ts` for
      // the table and why an already-configured card opens on the form.
      setPage(startPage({
        browserAvailable: handle !== null,
        alreadyConfigured,
      }))
    }).catch(() => {
      if (!live) return
      // Unreachable: the card is the manual form, as it has always been.
      setBrowserLogin(null)
      if (!interacted.current) setPage('manual')
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Release the host's listener if the form goes away without the login being
  // used. Without this a closed form would leave a port bound until the next
  // login or a plugin reload.
  useEffect(() => () => { browserLogin?.cancel() }, [browserLogin])

  // Count down to the moment the callback stops being possible. Driven by the
  // service's own `expires_in`, so the number on screen and the deadline the
  // listener enforces agree. Ticks on a wall-clock difference rather than by
  // decrementing, so a throttled background tab does not drift.
  useEffect(() => {
    if (page !== 'waiting' || secondsLeft === undefined) return
    const deadline = Date.now() + secondsLeft * 1000
    const timer = window.setInterval(() => {
      setSecondsLeft(Math.max(0, Math.round((deadline - Date.now()) / 1000)))
    }, 1000)
    return () => { window.clearInterval(timer) }
    // Seeded once when the wait begins; the tick recomputes from the deadline,
    // so re-running on every `secondsLeft` change would restart the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page])

  // The login's outcome, written by the host when the credential lands. Read
  // from the document rather than awaited, because the person may be at the
  // cloud for minutes.
  const outcomeRaw = props.useLoginOutcome(snapshot => snapshot)

  /**
   * The outcome already recorded when this form opened.
   *
   * The document keeps the last login's outcome, so a form opened later would
   * otherwise react to a result that has nothing to do with it: after a
   * successful login the next open would close itself on the spot, and after a
   * failed one it would show that error before the person typed anything.
   * Baselines are per mount, which is per open — the interaction's key changes
   * on reopen, so the component remounts.
   */
  const outcomeAtMount = useRef<string | null>(null)
  if (outcomeAtMount.current === null) outcomeAtMount.current = outcomeRaw

  useEffect(() => {
    if (outcomeRaw === outcomeAtMount.current) return
    const outcome = decodeOutcome(outcomeRaw)
    if (outcome === undefined) return
    if (outcome.kind === 'succeeded') {
      // The store now holds a verified credential, so the form's job is done.
      setAk(''); setSk(''); setToken('')
      close()
      return
    }
    // Back to the first page rather than the manual form: the failure is shown
    // there, and the person can pick either route again — including retrying
    // the browser one, which is what a timeout calls for.
    setPage(browserLogin ? 'choose' : 'manual')
    setSecondsLeft(undefined)
    setError(outcome.kind === 'failed' && outcome.error !== ''
      ? t('form.browser.failed') + outcome.error
      : undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomeRaw])

  const onBrowserLogin = (): void | Promise<void> => {
    if (browserLogin === null || browserLogin === undefined) return
    setError(undefined)
    // Opened before the page flips, so a popup blocker's refusal is attributed
    // to the click rather than to a later render.
    if (!openLoginWindow(browserLogin.loginUrl)) {
      setError(t('form.browser.blocked'))
      return
    }
    setPage('waiting')
    setSecondsLeft(browserLogin.expiresInSeconds)
  }

  /**
   * Abandon the browser login.
   *
   * This is a cancel, not a dismissal: the card is up because a tool call is
   * blocked on it, so closing it has to answer that call. `cancel` does both —
   * it records the refusal against the request token (so the tool stops
   * asking) and withdraws the interaction — and it releases the host's
   * listener, whose URL is dead the moment this card goes away.
   */
  const onCancelWaiting = (): void => {
    onCancel()
  }

  /** Reopen the sign-in tab after the person closed it by accident. */
  const onReopen = (): void => {
    if (browserLogin === null || browserLogin === undefined) return
    if (!openLoginWindow(browserLogin.loginUrl)) setError(t('form.browser.blocked'))
  }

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
      // The form has served its purpose the moment the chip can show the
      // account name.
      close()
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
      if (!verdict.ok) {
        setError(verdict.error ?? t('form.clear.failed'))
        return
      }
      // Cleared, so the question is once again how to authenticate — which is
      // the choice page, and the only route to the browser login from here.
      // See `./start-page.ts`.
      if (!interacted.current) {
        setPage(afterClear({ browserAvailable: browserLogin !== null && browserLogin !== undefined }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setClearing(false)
    }
  }

  const onCancel = (): void => {
    // The form is going away, so the host's login listener has no one left to
    // serve. The unmount effect also covers this, but releasing here means the
    // port is free before the host is told the request was declined.
    browserLogin?.cancel()
    cancel()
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

  return (
    <div
      role="group"
      aria-label={t('form.title.manual')}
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
        {/* ── Page: choose ───────────────────────────────────────────────
            The first page, and only reached when this deployment can complete
            a browser login. Everywhere else the card opens straight onto the
            manual form and looks exactly as it did before this feature. */}
        {page === 'choose' && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 500, lineHeight: '22px' }}>
                {t('form.intro')}
              </span>
            </div>

            {error !== undefined && (
              <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>
                {error}
              </p>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => { void onBrowserLogin() }}
                style={{
                  ...buttonStyle(false),
                  background: 'var(--dsw-alias-button-primary-fill)',
                  color: 'var(--dsw-alias-label-primary-foreground)',
                }}>
                {t('form.browser.action')}
              </button>
              <button type="button" onClick={() => { setPage('manual'); setError(undefined) }}
                style={{
                  ...buttonStyle(false),
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  border: '0.5px solid var(--dsw-alias-border-l4)',
                }}>
                {t('form.browser.aksk')}
              </button>
              {/* The only way out of the card: it takes over the composer, so
                  "just ignore it" is not something the person can do. Worded
                  as declining the *request* rather than dismissing a panel,
                  because that is what it reports to the blocked tool call. */}
              <button type="button" onClick={onCancel}
                style={{
                  ...buttonStyle(false),
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  border: '0.5px solid var(--dsw-alias-border-l4)',
                  marginLeft: 'auto',
                }}>
                {t('form.browser.decline')}
              </button>
            </div>
          </>
        )}

        {/* ── Page: waiting ──────────────────────────────────────────────
            A browser login is in flight. The spinner says work is happening;
            the countdown says how long it can. Without the countdown this is
            an open-ended spinner that eventually just stops, which reads as a
            hang rather than as an expiry. */}
        {page === 'waiting' && (
          <>
            {/* Text, then the spinner under it. The reverse — a spinner beside
                a line of text — reads as a status bar rather than as a wait,
                and the countdown needs the full width to sit opposite. */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '8px 0' }}>
              <span role="status" style={{ fontSize: 14, fontWeight: 500, lineHeight: '22px' }}>
                {t('form.browser.waiting')}
              </span>
              <span className={SPINNER_CLASS} style={{ width: 28, height: 28 }} aria-hidden />
              {secondsLeft !== undefined && (
                <span style={{
                  fontSize: 13,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--dsw-alias-label-tertiary)',
                }}>
                  {t('form.browser.countdown', { time: formatCountdown(secondsLeft) })}
                </span>
              )}
            </div>

            {error !== undefined && (
              <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>
                {error}
              </p>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={onCancelWaiting}
                style={{
                  ...buttonStyle(false),
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  border: '0.5px solid var(--dsw-alias-border-l4)',
                }}>
                {t('form.dismiss')}
              </button>
              {/* The person may have closed the tab by accident. Reopening is
                  better than cancelling and starting over, which would take a
                  new port. */}
              <button type="button" onClick={onReopen}
                style={{
                  ...buttonStyle(false),
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  border: '0.5px solid var(--dsw-alias-border-l4)',
                  marginLeft: 'auto',
                }}>
                {t('form.browser.reopen')}
              </button>
            </div>
          </>
        )}

        {/* ── Page: undecided ────────────────────────────────────────────
            The probe has not answered yet, so which page this becomes is
            unknown. Rendering either one here is what produced a visible
            fault: the AK/SK fields appeared, the person began reading them,
            and the choice page replaced them a second later. A loading state
            is the honest thing to show when the answer is not in — and on a
            deployment where the probe works it lasts well under a frame. */}
        {page === undefined && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className={SPINNER_CLASS} style={{ width: 16, height: 16 }} aria-hidden />
            <span role="status" style={{ fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-secondary)' }}>
              {t('form.checking')}
            </span>
          </div>
        )}

        {/* ── Page: manual ───────────────────────────────────────────────
            The AK/SK form — unchanged, and where the card settles when the
            probe finds no browser path on this deployment. */}
        {page === 'manual' && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 500, lineHeight: '22px' }}>
                {t('form.title.manual')}
              </span>
              {prefilled && (
                <span
                  role="note"
                  style={{
                    fontSize: 12,
                    lineHeight: '18px',
                    color: 'var(--dsw-alias-state-warn-label)',
                  }}
                >
                  {t('form.prefilledFromEnv')}
                </span>
              )}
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
              <input type="password" value={ak} onChange={e => { interacted.current = true; setAk(e.target.value) }}
                style={inputStyle} placeholder={t('section.field.accessKey.placeholder')}
                aria-label={t('section.field.accessKey')} autoComplete="off" autoFocus />
            </div>
            <div style={fieldStyle}>
              <span style={labelStyle}>{t('section.field.secretKey')}</span>
              <input type="password" value={sk} onChange={e => { interacted.current = true; setSk(e.target.value) }}
                style={inputStyle} placeholder={t('section.field.secretKey.placeholder')}
                aria-label={t('section.field.secretKey')} autoComplete="off" />
            </div>
            <div style={fieldStyle}>
              <span style={labelStyle}>{t('section.field.token')}</span>
              <input type="password" value={token} onChange={e => { interacted.current = true; setToken(e.target.value) }}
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
              {/* cancel stays on every page, because this card is a takeover of
                  the composer rather than a banner: while it is up the person
                  cannot type or send, so declining has to be reachable from
                  wherever they are standing. back is added beside it only when
                  the probe proved there is a choice page to return to. */}
              <button type="button" onClick={onCancel} disabled={busy}
                style={{
                  ...buttonStyle(busy),
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-primary)',
                  border: '0.5px solid var(--dsw-alias-border-l4)',
                }}>
                {t('form.dismiss')}
              </button>
              {browserLogin !== null && browserLogin !== undefined && (
                <button type="button" onClick={() => { setPage('choose'); setError(undefined) }} disabled={busy}
                  style={{
                    ...buttonStyle(busy),
                    background: 'transparent',
                    color: 'var(--dsw-alias-label-primary)',
                    border: '0.5px solid var(--dsw-alias-border-l4)',
                  }}>
                  {t('form.back')}
                </button>
              )}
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
          </>
        )}
      </form>
    </div>
  )
}

/**
 * Render a countdown as `m:ss`.
 *
 * Language-neutral on purpose: the surrounding sentence is localised, and a
 * number plus a unit needs no translation to read — whereas spelling out
 * "minutes"/"分" would put a second copy of the same unit in both dictionaries
 * for no gain. Tabular figures are applied at the call site so the digits do
 * not jitter as they change.
 *
 * @param seconds - seconds remaining.
 */
function formatCountdown(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  return `${String(minutes)}:${String(rest).padStart(2, '0')}`
}
