/**
 * Decides when the credential form is up.
 *
 * Kept out of the plugin body because it is the part that is easy to get
 * wrong and impossible to see going wrong: an interaction that is published
 * and never withdrawn leaves the form on screen over a request that no longer
 * exists, and nothing throws. The plugin body wires this to the slot
 * registry; this module holds only the decision.
 *
 * ## Two ways the form comes up
 *
 * The Host used to be the only source: it publishes which session is waiting
 * (`''` when none is), and this mirrored that into the one interaction the
 * composer chain selects on. The settings section's removal made the form the
 * only credential surface, so the chips now open it directly — a *manual*
 * open, with no request behind it. The two sources meet here under one rule
 * set:
 *
 *   - A Host request REPLACES whatever is up, manual or not: a blocked tool
 *     call outranks a form the person opened to browse, and the request's
 *     session decides where the form renders. A request landing on the
 *     manual form's own session takes the form over the same way — by
 *     republishing with a request-owned interaction, because the manual flag
 *     lives on the published object and the renderer only re-renders on a new
 *     reference.
 *   - A request ending (`''`) takes the form down and does NOT fall back to a
 *     manual open. The person answered the request (or declined it); the form
 *     has served its purpose and staying up would be a stale surface.
 *   - A manual open while a request's form is already up is a no-op — the
 *     person is already looking at the form, just through the other door.
 *   - A manual open while no form is up publishes a manual interaction bound
 *     to the current session, and only a manual close (or dispose) withdraws
 *     it: no request exists to end it, and the ordinary composer must come
 *     back when the person is done.
 *
 * The manual interaction needs a session id too — `conversation.composer` is
 * session-scoped — but unlike the Host's, it is chosen at click time (the
 * chip knows its session) rather than mirrored.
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

/** Mirrors "which session is waiting" and the manual open/close onto the composer's pending interaction. */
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
  /**
   * Open the form manually for one session.
   *
   * A no-op while any form is up (manual or Host-driven): the person is
   * already looking at the form. Publishing a second interaction for the same
   * surface would remount the component and discard what was typed.
   *
   * @param sessionId - the conversation the manually-opened form renders in.
   */
  readonly open: (sessionId: string) => void
  /**
   * Close a manually-opened form.
   *
   * A no-op unless the current form is the manual one: a Host-driven form
   * belongs to the waiting request and only the request's end takes it down —
   * a chip click must never cancel a blocked tool call's form out from under it.
   */
  readonly close: () => void
  /** The interaction currently published, if any. For tests and diagnostics. */
  readonly current: () => CredentialFormInteraction | undefined
  /** Whether the current form was opened manually (no Host request behind it). */
  readonly manual: () => boolean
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
  let manual = false

  const clear = (): void => {
    withdraw?.()
    withdraw = undefined
    open = undefined
    manual = false
  }

  const publishFor = (sessionId: string, isManual: boolean): CredentialFormInteraction => {
    withdraw?.()
    const interaction = credentialFormInteraction(sessionId, isManual)
    open = interaction
    manual = isManual
    withdraw = publish(interaction)
    return interaction
  }

  return {
    current: () => open,
    manual: () => manual && open !== undefined,

    sync: (sessionId) => {
      if (sessionId === '') {
        // No request. Withdraw whatever is up so the ordinary composer comes
        // back — this is the path a successful submit takes, since the Host
        // clears the field once the credential is stored. It also ends the
        // manual posture: the person answered (or declined) the request, and
        // re-showing a manual form underneath would be a stale surface, not a
        // courtesy.
        if (open === undefined) return
        clear()
        return
      }

      // A request for the session whose form is already up. When the form was
      // Host-driven this is the idempotent re-push (no republish — a new `key`
      // would remount the component and throw away the person's input). When
      // it was the MANUAL form, the request must now own it — and ownership
      // cannot be recorded in a local variable alone: the published
      // interaction object is what the composer chain hands the component,
      // the pending-interaction domain compares and projects by reference,
      // and mutating a field on it would notify no one. So the takeover
      // republishes with a request-owned interaction (new `key`, manual:
      // false). The remount clears the half-typed fields — accepted here,
      // because the alternative is a form whose title and cancel button lie
      // about who owns it for as long as it stays up.
      if (open?.sessionId === sessionId) {
        if (!manual) return
        publishFor(sessionId, false)
        return
      }

      // A different session owns the request now (the previous call ended and
      // a new one asked). Replace the presentation, whatever it was — a
      // request outranks a manual open, and the request's session decides
      // where the form renders.
      publishFor(sessionId, false)
    },

    open: (sessionId) => {
      // Already up, through either door: a second interaction would remount
      // the form and discard the person's input.
      if (open !== undefined) return
      publishFor(sessionId, true)
    },

    close: () => {
      // Only the manual form answers to a chip click. A Host-driven form
      // belongs to the waiting request; closing it here would strand the
      // blocked tool call with a withdrawn prompt and no answer path.
      if (open === undefined || !manual) return
      clear()
    },

    dispose: () => {
      if (open === undefined) return
      clear()
    },
  }
}
