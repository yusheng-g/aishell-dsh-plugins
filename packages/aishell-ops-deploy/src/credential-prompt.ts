/**
 * Ask the person for Huawei Cloud credentials, from inside a tool call.
 *
 * When the MCP server asks for credentials and the store has none, the model
 * gets a dead end unless someone can be asked. This module is that ask: it
 * publishes a pending interaction, which the credentials package's browser half
 * renders as a masked form, and resolves with whatever the person supplied.
 *
 * ## Why the interaction lives here and the form lives in the credentials package
 *
 * The request originates on this side — this package owns the MCP connection and
 * is the only thing that knows the server wants credentials. The form must live
 * with the credentials UI, because it is the same form: same fields, same
 * password masking, same validation and storage path. So the two halves meet at
 * a Cordis event rather than an import, the same way the permission switch
 * meets its chip.
 *
 * ## Why there is no timeout
 *
 * A person may be fetching a key from the console. A form that disappears while
 * they are typing is worse than a tool call that waits. The `signal` is the way
 * out: it is the tool call's own cancellation, so ending the turn, or the
 * client tearing the call down, releases the wait. That is the same lifetime
 * contract the approval panel uses (it, too, has no timer of its own).
 *
 * ## One prompt at a time
 *
 * Several tools may hit the same missing credential concurrently. They share a
 * single prompt and a single answer — a second form for a request the person is
 * already looking at would be noise, and could be answered inconsistently.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/credential-prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import type { HostCredentials } from './client.ts'

/**
 * What the credential form collects.
 *
 * Deliberately without a region: the form is the one the credentials buttons
 * open, and that form stores no region — the region belongs to this package's
 * config
 * (`REGION_ENV`, `defaultRegion`), not to the credential store. The prompt adds
 * it on the way back to the tool call. See {@link createCredentialPrompter}.
 */
export interface SuppliedCredentials {
  readonly ak: string
  readonly sk: string
  /** Present only for STS credentials. */
  readonly securityToken?: string
}

export interface CredentialPromptRequest {
  /** Resolve the waiting tool call. `undefined` means the person supplied nothing. */
  readonly settle: (credentials: SuppliedCredentials | undefined) => void
  /** The asking tool call's cancellation, so an abandoned call releases the prompt. */
  readonly signal: AbortSignal | undefined
  /**
   * Session the asking call belongs to.
   *
   * The browser half needs it to file the form against the right conversation:
   * `conversation.composer` is session-scoped, so a pending interaction without
   * a session has nowhere to render. `undefined` when the call carried no agent
   * (a caller outside the agent loop), in which case no form can be shown.
   */
  readonly sessionId: string | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The MCP server asked for credentials and the store has none — show the
     * form. Emitted on the host; at most one prompt is open at a time.
     *
     * @mode emit
     */
    'aishell/credential-request'(request: CredentialPromptRequest): void
  }
}

/** Hands out the one shared prompt, and the answer it resolved with. */
export interface CredentialPrompter {
  /**
   * Show the credential form and wait for an answer.
   *
   * @param signal - the asking call's cancellation.
   * @param sessionId - the conversation the form renders in.
   * @returns credentials ready for the server (this package's region included),
   *          or `undefined` when nothing was supplied.
   */
  readonly request: (
    signal: AbortSignal | undefined,
    sessionId: string | undefined,
  ) => Promise<HostCredentials | undefined>
  /**
   * Resolve the open prompt. Called by the credentials package once its form
   * completes. A call with no prompt open is ignored.
   *
   * @param credentials - what the person supplied, or `undefined`.
   */
  readonly settle: (credentials: SuppliedCredentials | undefined) => void
}

/**
 * Build the prompter.
 *
 * The in-flight promise is shared, so concurrent callers await the same form;
 * the first caller's `signal` governs, which is correct because they are all
 * waiting on the same answer and a cancellation of any one of them means the
 * turn is ending anyway.
 *
 * @param ctx - host context, used to emit the request event.
 * @returns the prompter.
 */
export function createCredentialPrompter(
  ctx: Context,
  region: string,
): CredentialPrompter {
  let open: { resolve: (credentials: HostCredentials | undefined) => void } | undefined

  const settle = (credentials: SuppliedCredentials | undefined): void => {
    const current = open
    open = undefined
    // Add this package's region on the way out: the form does not collect one,
    // because the credential store does not hold one. The server requires it
    // with every credential.
    current?.resolve(credentials === undefined ? undefined : { ...credentials, region })
  }

  const request = (
    signal: AbortSignal | undefined,
    sessionId: string | undefined,
  ): Promise<HostCredentials | undefined> => {
    // Already asking: join the form that is up rather than opening a second.
    if (open !== undefined) return shared

    // No session means no conversation to render the form in. Report "nothing
    // supplied" rather than emitting a request nothing can answer — the caller
    // turns that into its failure message.
    if (sessionId === undefined) return Promise.resolve(undefined)

    const completion = Promise.withResolvers<HostCredentials | undefined>()
    const mine = { resolve: completion.resolve }
    open = mine
    shared = completion.promise

    // A cancelled call must not leave the form up: the turn is over, and
    // nobody is going to answer a prompt for it.
    //
    // The check is against `mine`, not against "a prompt is open": by the time
    // a late abort fires, this request may already have been settled and a
    // newer one opened. Settling that one would tear down the form the person
    // is currently answering.
    if (signal !== undefined) {
      const onAbort = (): void => {
        if (open === mine) settle(undefined)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    }

    ctx.emit('aishell/credential-request', { settle, signal, sessionId })
    return shared
  }

  /** The in-flight prompt. Concurrent callers await this one. */
  let shared: Promise<HostCredentials | undefined> = Promise.resolve(undefined)

  return { request, settle }
}
