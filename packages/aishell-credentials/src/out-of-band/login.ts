/**
 * One browser login, start to finish.
 *
 * ## What this module does
 *
 * The whole out-of-band flow, in the order the constraints force:
 *
 *   1. Bind the loopback port. **First**, because the port is not a secret — a
 *      local process could take it — and because the redirect URI cannot be
 *      formed without the port the OS just assigned.
 *   2. Ask the login service where the browser should go, and what callback to
 *      expect. That answer is the only thing that knows the provider's quirks.
 *   3. Check the plan's address against what actually bound. A plan naming a
 *      different port would leave the person signing in while nothing here
 *      could ever receive the result, and the symptom would be a bare timeout.
 *   4. Start serving the plan, and answer the reachability probe so a
 *      deployment where the callback cannot arrive says so immediately instead
 *      of after the person has been through a cloud login.
 *   5. Hand the browser URL back so the caller can open it.
 *   6. Wait for the payload, then map it through the provider's
 *      `credential_schema`.
 *   7. **Verify before returning.** The payload's origin cannot be
 *      authenticated — a local process can post to the port and forge the
 *      `Origin` header — so the only defense is asking the cloud whether the
 *      credential works. See the module note in `./listener.ts`.
 *
 * ## Why verification is not optional
 *
 * `credential` is the contract of this module: it resolves with a credential
 * that has already been proven against the cloud, or it rejects. A caller
 * cannot get an unverified credential out of it, because the one failure mode
 * that matters — a forged credential sailing into the store — is the one this
 * exists to prevent, and a boolean flag is something a caller can forget to
 * check.
 *
 * ## What verification does not catch
 *
 * It proves the credential is *valid*, not that it belongs to the account the
 * person meant to sign in as. A local attacker posting their own real
 * credential passes it. That is the residual risk the service's own docs
 * record as unfixable at the receiving end, and the reason the account is
 * reported back to the person rather than silently stored.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/out-of-band/login
 */

import {
  AuthContractError,
  listProviders,
  mapCredential,
  requestLogin,
  type ContractDeps,
  type MappedCredential,
  type ProviderInfo,
} from './contract.ts'
import { bindLoopback, type CallbackListener } from './listener.ts'

/**
 * A credential that has been proven against the cloud, and whose account is
 * therefore known.
 *
 * The two travel together because they are established by the same call:
 * verification both proves the credential and names the account it belongs to,
 * so separating them would leave the caller to look the name up again — which
 * is the bug this pairing avoids.
 */
export interface VerifiedCredential {
  readonly credential: MappedCredential
  /** The account the credential belongs to, as IAM reported it. */
  readonly accountName: string
}

/**
 * A run of the browser-login flow.
 *
 * The two promises are separate rather than one: `loginUrl` resolves as soon
 * as there is somewhere to send the browser, and `credential` resolves much
 * later, when the person has finished. A single promise would make the caller
 * wait for a URL it needs in order to start the wait.
 */
export interface BrowserLogin {
  /** The address the callback listener bound to, `host:port`. */
  readonly address: string
  /**
   * URL to fetch from the page to test whether it can reach the listener.
   *
   * Known as soon as the login starts — the port and nonce are both fixed by
   * then — so it is a plain value rather than a promise.
   */
  readonly probeUrl: string
  /** Where to send the browser. */
  readonly loginUrl: string
  /**
   * How long the login stays valid, in seconds — the service's own figure.
   *
   * Sent to the browser half so the waiting card can count down to the moment
   * the callback stops being possible, rather than showing an open-ended
   * spinner.
   */
  readonly expiresInSeconds: number
  /** The verified credential, or a rejection explaining why there is none. */
  readonly credential: Promise<VerifiedCredential>
  /** Abandon the login: close the listener and reject anything pending. */
  readonly cancel: () => void
}

/**
 * Find the provider to sign in with, and the schema its credentials use.
 *
 * Separate from {@link startBrowserLogin} because it needs no socket: the
 * browser half can ask "is this even available, and what am I signing in to?"
 * before anything binds.
 *
 * @param providerId - the provider to look for.
 * @param deps - transport overrides.
 * @returns the provider, or `undefined` when the service does not offer it.
 * @throws {AuthContractError} when the service is unreachable or answers unusably.
 */
export async function findProvider(
  providerId: string,
  deps: ContractDeps = {},
): Promise<ProviderInfo | undefined> {
  const providers = await listProviders(deps)
  return providers.find(provider => provider.id === providerId)
}

/** Options for {@link startBrowserLogin}. */
export interface StartLoginOptions {
  /** The provider, as the service describes it — including its `credential_schema`. */
  readonly provider: ProviderInfo
  /**
   * Proves a credential works, and names the account it belongs to.
   *
   * Called before anything is returned, and a rejection ends the login — a
   * throw is the only way to say no, so there is no boolean a caller could
   * forget to check. The resolved name is what a successful login reports.
   */
  readonly verify: (credential: MappedCredential) => Promise<unknown>
  /**
   * Path the reachability probe is answered on.
   *
   * Supplied by the caller because the browser half must be told the same
   * value, and it is the browser half that sends the probe.
   */
  readonly probePath: string
  /** Transport overrides for the contract calls. */
  readonly contract?: ContractDeps | undefined
}

/** A value that cannot be guessed from the port alone. */
function randomNonce(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * How long to wait when the service does not say.
 *
 * The service's own contract states ten minutes; this matches it rather than
 * inventing a different number, so a response omitting the field behaves the
 * same as one carrying the documented value.
 */
const DEFAULT_EXPIRES_SECONDS = 600

/**
 * Detach a timer from the event loop, when the runtime has that notion.
 *
 * Node's timer objects carry `unref`; a browser's are numbers. This package's
 * tsconfig compiles against the DOM signature (the browser half is most of
 * it), so the method is reached through a narrow cast rather than declared.
 *
 * @param timer - the timer handle, of whichever shape this runtime uses.
 */
function unrefIfPossible(timer: ReturnType<typeof setTimeout> | undefined): void {
  const candidate = timer as { unref?: () => void } | undefined
  if (typeof candidate?.unref === 'function') candidate.unref()
}

/**
 * Begin a browser login.
 *
 * Everything it returns is settled by the time it returns except `credential`,
 * which resolves when the person finishes signing in. The bind, the plan fetch
 * and the plan check all happen first, so a caller that gets a login back
 * knows there is a listener and somewhere to send the browser — a failure in
 * any of those throws instead.
 *
 * @param options - provider, verifier, and the probe path.
 * @returns the running login.
 * @throws {AuthContractError} when the port cannot be bound, the service
 *   cannot be reached, or the plan names an address this machine is not on.
 */
export async function startBrowserLogin(options: StartLoginOptions): Promise<BrowserLogin> {
  const { provider, verify, probePath, contract } = options

  // 1. Bind first. Everything downstream needs the port, and the window in
  //    which another process could take it is shortest this way.
  const bound = await bindLoopback()
  let cancelled = false

  try {
    // 2. Ask the service where to go. The redirect URI carries the port the OS
    //    just assigned; the path is ours, and a provider that ignores it says
    //    so in the plan it returns.
    const target = await requestLogin(provider.id, `http://${bound.address}/`, contract)

    // 3. The plan must name the address that bound. The service's own reference
    //    client makes this check for the same reason: a mismatch would
    //    otherwise surface as a timeout with the cause invisible.
    if (target.callback.address !== '' && target.callback.address !== bound.address) {
      throw new AuthContractError(
        `The login service expects the callback at ${target.callback.address}, but this `
        + `machine is listening on ${bound.address}. Refusing to wait for a callback that `
        + `cannot arrive.`,
      )
    }

    // 4. Start serving. The probe nonce is minted here rather than by the
    //    caller so the two halves of the probe — what the listener expects and
    //    what the page fetches — cannot drift apart.
    const nonce = randomNonce()
    const listener: CallbackListener = bound.serve(target.callback, { path: probePath, nonce })
    const probeUrl = `http://${bound.address}${probePath}?n=${nonce}`

    // Resolved once, here, so the deadline the browser counts down to and the
    // one the listener enforces are the same number rather than two readings
    // of the same field.
    const expiresInSeconds = target.expires_in > 0 ? target.expires_in : DEFAULT_EXPIRES_SECONDS

    let settleCredential: (value: VerifiedCredential) => void
    let failCredential: (error: Error) => void
    const completion = Promise.withResolvers<VerifiedCredential>()
    settleCredential = completion.resolve
    failCredential = completion.reject
    const credential = completion.promise
    // The caller may only await the login URL, or abandon the flow; a
    // rejection with no awaiter must not become an unhandled rejection.
    credential.catch(() => {})

    void (async (): Promise<void> => {
      // The service states how long the login stays valid; past that the
      // callback will not come. Without a bound, someone who walks away leaves
      // the port held and the form waiting for an answer that cannot arrive —
      // and every later attempt would be refused as "already in progress".
      // A zero or missing value falls back to the service's own contract
      // figure rather than to no bound at all.
      const expirySeconds = expiresInSeconds
      let expiry: ReturnType<typeof setTimeout> | undefined
      const expired = new Promise<'expired'>((resolve) => {
        expiry = setTimeout(() => { resolve('expired') }, expirySeconds * 1000)
        // Node keeps the process alive for a pending timer, and this one can
        // run for ten minutes; it must not hold a host open after everything
        // else is done. A browser timer is a number and has no `unref`, which
        // is why the method is probed rather than assumed — this package
        // compiles against the DOM signature.
        unrefIfPossible(expiry)
      })

      let payload: Record<string, unknown>
      try {
        const outcome = await Promise.race([
          listener.accepted.then(value => ({ kind: 'accepted' as const, value })),
          expired.then(() => ({ kind: 'expired' as const })),
        ])
        if (outcome.kind === 'expired') {
          // Close the listener first: the port is the resource, and the
          // rejection below tells the person what happened.
          bound.close()
          failCredential(new AuthContractError(
            `The browser sign-in was not completed within ${String(Math.round(expirySeconds / 60))} minutes. `
            + 'Open the credential form again to retry.',
          ))
          return
        }
        payload = outcome.value
      } catch (error) {
        if (cancelled) return
        failCredential(error instanceof Error ? error : new Error(String(error)))
        return
      } finally {
        if (expiry !== undefined) clearTimeout(expiry)
      }
      if (cancelled) return

      // 6. Map through the provider's declared schema. A payload that does not
      //    satisfy it is a malformed callback, not a credential: storing half a
      //    pair is exactly what the store's single-record design exists to
      //    prevent.
      const mapped = mapCredential(provider.credential_schema, payload)
      if (mapped === undefined) {
        failCredential(new AuthContractError(
          'The callback arrived but did not carry the fields the provider declared.',
        ))
        return
      }

      // 7. Verify before handing anything back. See the module note. The call
      //    both proves the credential and names its account, so the two are
      //    settled together — a later lookup of the name would read the store
      //    before the reconcile loop has caught up with this write.
      let accountName: unknown
      try {
        accountName = await verify(mapped)
      } catch (error) {
        failCredential(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (cancelled) return
      settleCredential({
        credential: mapped,
        accountName: typeof accountName === 'string' ? accountName : '',
      })
    })()

    return {
      address: bound.address,
      probeUrl,
      loginUrl: target.login_url,
      expiresInSeconds,
      credential,
      cancel: () => {
        if (cancelled) return
        cancelled = true
        bound.close()
        failCredential(new AuthContractError('The browser login was cancelled.'))
      },
    }
  } catch (error) {
    // Nothing is serving yet: the plan never arrived, so the socket has no
    // reason to stay bound.
    bound.close()
    throw error
  }
}
