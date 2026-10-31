/**
 * The host-side routes the browser half drives a browser login through.
 *
 * ## Why the flow lives on the host
 *
 * None of it can live in the browser half: the credential arrives at a
 * loopback socket only the host can bind, the plan comes from a service the
 * host reaches, and verification needs the signer. So the host owns the flow
 * and the browser half asks for each step.
 *
 * ## The two routes, and why there is no third
 *
 *   POST .../login/start   -> bind, fetch the plan, start serving; answer with
 *                             where to send the browser and where to probe
 *   POST .../login/cancel   -> the person dismissed the form
 *
 * There is deliberately no `finish`. The outcome arrives on its own schedule —
 * whenever the person finishes signing in, up to ten minutes later — so
 * polling for it would mean a long-held HTTP request, which proxies time out
 * and which this codebase already has a better channel for: the entry's
 * settings document, which the browser half subscribes to. See
 * `./login-status.ts`. The host stores the credential and records the outcome
 * there; nothing needs to ask.
 *
 * ## What `start` does and does not guarantee
 *
 * It returns once a listener is bound and a plan is honoured. It says nothing
 * about whether the browser can *reach* that listener — only a request from
 * the browser answers that, which is what `probeUrl` is for. The page fetches
 * it and decides; the host is not told the result, because the page's decision
 * is the only thing that uses it.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/out-of-band/routes
 */

import type { ProviderInfo } from './contract.ts'

/** Path the browser half posts to, to begin a login. */
export const LOGIN_START_PATH = '/api/aishell/credentials/login/start'
/** Path the browser half posts to, to abandon a login. */
export const LOGIN_CANCEL_PATH = '/api/aishell/credentials/login/cancel'

/**
 * Path the probe is served on, on the callback listener.
 *
 * On the listener rather than the host's `/api` route deliberately: the
 * question is whether the browser can reach *that* socket, so the probe has to
 * be answered there. Under a name no provider will use as a callback path —
 * the shipped provider posts to the root, so anything else is free.
 */
export const LOGIN_PROBE_PATH = '/__aishell_probe'

/** What the browser half is told when a login starts. */
export interface LoginStartResult {
  readonly ok: true
  /** URL to open in the browser. */
  readonly loginUrl: string
  /**
   * URL the page fetches to test whether it can reach the callback listener.
   *
   * Fetching it is the whole test. A page that cannot reach it will not be
   * able to receive the cloud's callback either, which is the case this
   * reports early instead of after a ten-minute cloud login.
   *
   * What it does *not* test: the cloud's own post. That comes from a different
   * origin and so exercises CORS and Private Network Access differently. This
   * answers only the precondition — is the port reachable from where the
   * browser is — which is the part that varies by deployment.
   */
  readonly probeUrl: string
  /** Provider being signed in with, for the copy the form shows. */
  readonly providerName: string
  /**
   * Seconds until the login stops being completable.
   *
   * The waiting card counts down to this so the person can see how long they
   * have, instead of watching an open-ended spinner that will eventually just
   * stop.
   */
  readonly expiresInSeconds: number
}

/** Host-side operations the routes delegate to, injected so they are testable. */
export interface LoginRouteDeps {
  /**
   * Look up a provider by id.
   *
   * @param providerId - the provider the browser half asked for.
   * @returns the provider, or `undefined` when the service does not offer it.
   */
  readonly findProvider: (providerId: string) => Promise<ProviderInfo | undefined>
  /**
   * Bind a listener, fetch the plan, and start serving.
   *
   * Resolves once both URLs are known. The credential is not awaited here —
   * it arrives whenever the person finishes, and is delivered through the
   * settings document rather than as this call's result.
   *
   * @param provider - the provider to sign in with.
   * @returns where to send the browser, and where to probe.
   */
  readonly begin: (provider: ProviderInfo) => Promise<LoginStartResult>
  /** Abandon any login in progress and release its port. */
  readonly cancel: () => void
  /** Whether a login is already in progress. */
  readonly inProgress: () => boolean
}

/** One JSON response the browser half reads. */
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

/** Read a JSON object body, or `{}` when it is absent or unreadable. */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await request.text())
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

/** The login routes, bound to their collaborators. */
export function createLoginRoutes(deps: LoginRouteDeps): {
  start: (request: Request) => Promise<Response>
  cancel: () => Promise<Response>
} {
  const { findProvider, begin, cancel, inProgress } = deps

  return {
    start: async (request: Request): Promise<Response> => {
      // One login at a time. The shipped provider's callback carries no
      // correlation string, so two concurrent logins could not be told apart
      // — and the service's own contract says a login occupies a port.
      if (inProgress()) {
        return json({ ok: false, error: 'A browser login is already in progress.' }, 409)
      }
      const body = await readBody(request)
      const providerId = typeof body.provider === 'string' && body.provider !== ''
        ? body.provider
        : 'huaweicloud'

      let provider: ProviderInfo | undefined
      try {
        provider = await findProvider(providerId)
      } catch (error) {
        // The service is unreachable or answered unusably. This is the
        // "feature unavailable on this deployment" case, which the browser
        // half responds to by not offering the entry at all.
        return json({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }, 503)
      }
      if (provider === undefined) {
        return json({ ok: false, error: `No login provider named ${providerId}.` }, 404)
      }
      if (provider.delivery !== 'out_of_band') {
        // Only the out-of-band flow is implemented. A brokered provider needs
        // an exchange step, and no provider offers that today.
        return json({
          ok: false,
          error: `Provider ${providerId} uses "${provider.delivery}", which this plugin cannot complete.`,
        }, 501)
      }

      try {
        return json(await begin(provider))
      } catch (error) {
        return json({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }, 502)
      }
    },

    cancel: (): Promise<Response> => {
      cancel()
      return Promise.resolve(json({ ok: true }))
    },
  }
}
