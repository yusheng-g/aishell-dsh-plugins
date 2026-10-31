/**
 * Browser-login support, as the form sees it.
 *
 * ## What the form needs to know
 *
 * Two things, and they arrive by different routes:
 *
 *   - **Can this deployment do it at all?** Answered by the probe, on demand,
 *     because only the browser can answer it. See below.
 *   - **How did the last attempt end?** Read from the entry's settings
 *     document, which the host writes when the credential lands — the person
 *     may be at the cloud for minutes, so there is nothing to await.
 *
 * ## Why the capability is probed rather than assumed
 *
 * The cloud posts the credential to `127.0.0.1` *as the browser's machine
 * resolves it*, so the flow only works when the browser and the host are the
 * same machine. That is not knowable from either side: an SSH-forwarded
 * session makes a distant browser look local to the host, and a distant host
 * look local to the page. So the browser asks a question only it can ask —
 * *can I reach the host's listener?* — by fetching it.
 *
 * This is also why the capability is never cached. Reachability depends on
 * things that change under the user's feet (a VPN, a tunnel, a port taken
 * between attempts), and a cached "no" would keep the entry hidden after
 * someone fixed their setup.
 *
 * ## The cost of asking
 *
 * `start` binds a loopback port on the host and fetches the provider's
 * callback plan. That work is not wasted when the answer is yes — it is the
 * login, already begun, and clicking the entry only opens the URL it returned.
 * When the answer is no, the port is released immediately.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/login-flow
 */

import { PROBE_HEADER } from '../login-status.ts'

/**
 * A browser login the host has begun and the browser can reach.
 *
 * Holding this means a listener is bound and waiting, so it must be released —
 * see {@link BrowserLoginHandle.cancel} — when the form closes without using
 * it.
 */
export interface BrowserLoginHandle {
  /** URL to open when the person chooses this path. */
  readonly loginUrl: string
  /** Provider's display name, for the copy that names it. */
  readonly providerName: string
  /**
   * Seconds until the login stops being completable, as the service stated it.
   *
   * The waiting card counts down to this. The host enforces the same number on
   * its listener, so what the person sees and what the port does agree.
   */
  readonly expiresInSeconds: number
  /** Release the host's listener; the login will not complete. */
  readonly cancel: () => void
}

/**
 * How long either half of the capability check may take.
 *
 * Short, because both are expected to be immediate: a loopback request that
 * works answers in well under a millisecond. The bound exists so a deployment
 * that cannot do this says so by falling through to the manual form rather
 * than by leaving the card blank.
 */
const PROBE_TIMEOUT_MS = 3000

/** Routes the browser half drives a login through. */
const LOGIN_START_ROUTE = 'api/aishell/credentials/login/start'
const LOGIN_CANCEL_ROUTE = 'api/aishell/credentials/login/cancel'

/** What the host answers a successful `start` with. */
interface StartResponse {
  readonly ok: boolean
  readonly loginUrl?: string
  readonly probeUrl?: string
  readonly providerName?: string
  readonly expiresInSeconds?: number
  readonly error?: string
}

/**
 * Reachability check, then login.
 *
 * Starts a login on the host and then proves this page can reach the listener
 * it bound. The probe request goes from this browser to loopback, which is the
 * same journey the cloud's callback will make.
 *
 * ## Why the probe is not a plain GET
 *
 * It carries a custom header, which makes it a non-simple request: the browser
 * must send a CORS preflight first, and only proceeds if the answer is right.
 * The cloud's callback is a JSON POST and therefore *always* preflights, so a
 * plain GET would test a path the callback never takes — and could pass on a
 * deployment where the real preflight fails (a missing Private Network Access
 * allow header, say), which is the one wrong answer this check must not give.
 *
 * @returns a handle when the login is reachable, or `undefined` when it is
 *   not — the ordinary outcome on a deployment where the browser is elsewhere.
 */
export async function startBrowserLogin(): Promise<BrowserLoginHandle | undefined> {
  let started: StartResponse
  try {
    const response = await fetch(LOGIN_START_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
      // Bounded: this call reaches the login service, which can be slow or
      // black-holed. Without a deadline the card would sit on its first page
      // with no buttons and no explanation until the browser gave up.
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    started = await response.json() as StartResponse
  } catch {
    // The route is unreachable, which on this surface means the host half is
    // not serving it. Nothing to offer.
    return undefined
  }
  if (started.ok !== true || started.loginUrl === undefined) return undefined

  const loginUrl = started.loginUrl
  const providerName = started.providerName ?? ''
  // A service that omits the figure has no countdown to show; the listener
  // still enforces its own default, so the wait is bounded either way.
  const expiresInSeconds = started.expiresInSeconds ?? 0
  const cancel = (): void => {
    void fetch(LOGIN_CANCEL_ROUTE, { method: 'POST' }).catch(() => {
      // The host releases the port when the plugin unloads or the next login
      // starts; a failed cancel is not worth surfacing to the person.
    })
  }

  // No probe URL means the host could not describe one. Treat that as "cannot
  // verify reachability" rather than "reachable": offering the entry would
  // send someone through a cloud login that has nowhere to land.
  if (started.probeUrl === undefined || started.probeUrl === '') {
    cancel()
    return undefined
  }

  try {
    const probe = await fetch(started.probeUrl, {
      method: 'GET',
      // See the module note: the header is what forces the preflight.
      headers: { [PROBE_HEADER]: '1' },
      // A loopback request that is going to be refused is refused at once.
      // The deadline is for the case where the address accepts the connection
      // and then says nothing — a tunnel or proxy swallowing it — which would
      // otherwise hang the card in place of showing the manual form.
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!probe.ok) {
      cancel()
      return undefined
    }
  } catch (error) {
    // A network failure here is the answer, not an error: this is what a
    // different-machine deployment looks like from the page — a tunnel that
    // proxies the page but not the loopback port, say. It is also what a
    // blocked request looks like (CSP, mixed content), which is the same
    // situation for the person — the callback cannot arrive either way.
    void error
    cancel()
    return undefined
  }

  return { loginUrl, providerName, expiresInSeconds, cancel }
}

/**
 * Open a login URL in a new tab.
 *
 * A separate tab rather than a redirect: the form has unsaved state and the
 * person may come back to paste a key instead, and a login that navigated away
 * from the conversation would lose it.
 *
 * ## Why `noopener` is set after opening, not passed in
 *
 * `window.open` returns `null` whenever `noopener` appears in its features
 * string — by specification, not as a failure. Passing it there would make
 * every successful open look blocked, so the tab is opened plainly and the
 * opener reference is severed immediately afterwards, which is the same
 * protection without losing the success signal.
 *
 * @param url - the URL the host returned.
 * @returns whether the browser opened it; a popup blocker says no.
 */
export function openLoginWindow(url: string): boolean {
  const opened = window.open(url, '_blank')
  if (opened === null) return false
  // Sever the reference the `noopener` feature would have withheld. The tab is
  // a cloud sign-in page this app has no business scripting.
  try {
    opened.opener = null
  } catch {
    // Cross-origin windows refuse the assignment; the reference is already
    // useless to us either way, so this is not a failure.
  }
  return true
}
