/**
 * Decides when the credential form is up.
 *
 * Kept out of the plugin body because it is the part that is easy to get
 * wrong and impossible to see going wrong: an interaction that is published
 * and never withdrawn leaves the form on screen over a request that no longer
 * exists, and nothing throws. The plugin body wires this to the slot
 * registry; this module holds only the decision.
 *
 * The Host is the source of truth. It publishes which session is waiting
 * (`''` when none is), and this mirrors that into the one interaction the
 * composer chain selects on.
 *
 * ## Why a closure and not a class
 *
 * Written as a factory because the browser half is compiled by oxc, and a
 * class with private (`#`) fields makes that compiler panic
 * (`oxc_transformer ... es2022/class_properties/class_details.rs:138:
 * internal error: entered unreachable code`), which fails the CJS build and
 * leaves `lib/client.js` unwritten — DSH then refuses to start. The state here
 * is two variables either way, so the closure costs nothing and cannot trip it.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/credential-form-visibility
 */

import { credentialFormInteraction, type CredentialFormInteraction } from './CredentialFormInteraction.ts'

/** Publishes one interaction and returns the function that withdraws it. */
export type PublishInteraction = (interaction: CredentialFormInteraction) => () => void

/** Mirrors "which session is waiting" onto the composer's pending interaction. */
export interface CredentialFormVisibility {
  /**
   * Apply the Host's current state.
   *
   * Idempotent: calling it with the state it already reflects changes nothing,
   * which is what keeps a re-render from remounting the form and discarding
   * what the person typed.
   *
   * @param sessionId - the session waiting for credentials, or `''` for none.
   */
  readonly sync: (sessionId: string) => void
  /** The interaction currently published, if any. For tests and diagnostics. */
  readonly current: () => CredentialFormInteraction | undefined
  /** Withdraw any open form. Called when the plugin fiber is disposed. */
  readonly dispose: () => void
}

/**
 * Build the visibility state machine.
 *
 * @param publish - how to put an interaction in front of the composer.
 */
export function createCredentialFormVisibility(
  publish: PublishInteraction,
): CredentialFormVisibility {
  let open: CredentialFormInteraction | undefined
  let withdraw: (() => void) | undefined

  const clear = (): void => {
    withdraw?.()
    withdraw = undefined
    open = undefined
  }

  return {
    current: () => open,

    sync: (sessionId) => {
      if (sessionId === '') {
        // No request. Withdraw whatever is up so the ordinary composer comes
        // back — this is the path a successful submit takes, since the Host
        // clears the field once the credential is stored.
        if (open === undefined) return
        clear()
        return
      }

      // Already showing this session's form. Republishing would mint a new
      // `key` and remount the component, throwing away the person's input.
      if (open?.sessionId === sessionId) return

      // A different session owns the request now (the previous call ended and
      // a new one asked). Replace the presentation.
      withdraw?.()
      const interaction = credentialFormInteraction(sessionId)
      open = interaction
      withdraw = publish(interaction)
    },

    dispose: () => {
      if (open === undefined) return
      clear()
    },
  }
}
