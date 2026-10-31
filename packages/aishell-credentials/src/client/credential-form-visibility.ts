/**
 * Decides when the credential form is up.
 *
 * Kept out of the plugin body because it is the part that is easy to get wrong
 * and impossible to see going wrong: an interaction that is published and never
 * withdrawn leaves the form on screen, and nothing throws. The plugin body wires
 * this to the slot registry; this module holds only the decision.
 *
 * ## One way the form comes up
 *
 * A chip opens it. That is the whole model.
 *
 * There used to be a second source — the Host publishing which session had a
 * tool call blocked on credentials — and this module reconciled the two, with
 * rules about which one owned the form and how a takeover republished the
 * interaction. That request channel is gone: no tool call blocks on credentials
 * any more, so a Host request cannot arrive, and every rule about outranking
 * one describes a situation that cannot happen.
 *
 * The rules that remain are the ones a single door needs:
 *
 *   - An open while the form is already up is a no-op. Publishing a second
 *     interaction would remount the component and discard what was typed.
 *   - A close, or a dispose, withdraws it, and the ordinary composer comes back.
 *
 * ## Why a closure and not a class
 *
 * Written as a factory because the browser half is compiled by oxc, and a class
 * with private (`#`) fields makes that compiler panic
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

/** Opens and closes the form on the composer's pending interaction. */
export interface CredentialFormVisibility {
  /**
   * Open the form for one session.
   *
   * A no-op while it is already up: the person is looking at it, and a new
   * interaction would remount the component and throw away what they typed.
   *
   * @param sessionId - the conversation the form renders in.
   */
  readonly open: (sessionId: string) => void
  /** Withdraw the open form, if any, restoring the ordinary composer. */
  readonly close: () => void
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

    open: (sessionId) => {
      if (open !== undefined) return
      const interaction = credentialFormInteraction(sessionId)
      open = interaction
      withdraw = publish(interaction)
    },

    close: () => {
      if (open === undefined) return
      clear()
    },

    dispose: () => {
      if (open === undefined) return
      clear()
    },
  }
}