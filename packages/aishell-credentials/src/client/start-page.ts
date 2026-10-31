/**
 * Which page the credential card opens on.
 *
 * ## Why this is its own module
 *
 * The decision is three booleans wide and was previously spelled inline in the
 * component, where it could only be observed by rendering — which this package
 * has no test dependency for, so it was not observed at all. The rule that
 * matters is easy to state and easy to get subtly wrong: a card opened by
 * somebody who already has a credential must not ask them how they would like
 * to obtain one.
 *
 * Kept as a pure function over values rather than a hook or a method, so the
 * whole table can be driven from a spec.
 *
 * ## The two facts it turns on
 *
 *   - **Is a credential already stored?** Someone who has one is asking a
 *     different question — "which account am I on, and how do I change it" —
 *     than someone who has none. The card opens on the form for them, which is
 *     where the account name and the clear button live.
 *   - **Did the reachability probe find a browser route?** With no browser
 *     route there is nothing to choose between, so the choice page does not
 *     exist on that deployment and the form is the only page there is.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/start-page
 */

/** A page the credential card can be showing. */
export type CredentialPage = 'choose' | 'manual' | 'waiting'

/**
 * The page a card opens on.
 *
 * `undefined` means the probe has not answered yet, and is the honest value for
 * that moment: rendering either page then is what makes the fields appear and
 * get replaced a moment later.
 *
 * @param options - the two facts the decision turns on.
 * @param options.browserAvailable - whether a browser login is possible here;
 *   `undefined` while the probe is still running.
 * @param options.alreadyConfigured - whether a credential is already stored.
 * @returns the page to show, or `undefined` while the answer is unknown.
 */
export function startPage(options: {
  readonly browserAvailable: boolean | undefined
  readonly alreadyConfigured: boolean
}): CredentialPage | undefined {
  const { browserAvailable, alreadyConfigured } = options
  // Not answered yet. Any page chosen here is a guess, and guessing is what
  // produced the visible fault this exists to prevent.
  if (browserAvailable === undefined) return undefined
  // No browser route: nothing to choose between, so the form is the only page.
  if (!browserAvailable) return 'manual'
  // A credential is already held. The choice page decides *how* to obtain one,
  // which is not the question this person is asking — and reaching the browser
  // route from here is one click away, via the form's back button.
  if (alreadyConfigured) return 'manual'
  return 'choose'
}

/**
 * The page after a credential is cleared.
 *
 * Clearing puts the person back where someone with no credential stands, so the
 * question is once again "how would you like to authenticate" — which is the
 * choice page. It is also the only route to the browser login from the form, so
 * a person who came here to switch methods lands where that is offered.
 *
 * @param options - the same facts {@link startPage} takes.
 * @returns the page to show; never `undefined`, since this is not a first render.
 */
export function afterClear(options: {
  readonly browserAvailable: boolean | undefined
}): CredentialPage {
  // Without a browser route the form is the only surface, and stays put.
  return options.browserAvailable === true ? 'choose' : 'manual'
}
