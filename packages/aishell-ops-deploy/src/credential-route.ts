/**
 * Host route for the MCP server's credential reset.
 *
 * Clearing credentials is a two-store operation: this plugin's credential
 * store (`aishell-dsh` keyring, cleared by the credentials plugin's own route)
 * and the MCP server's own store, scoped to this plugin. The browser reaches
 * the second one here — the same authenticated browser-to-host HTTP round trip
 * the permission route uses, for the same reason: the store lives in the MCP
 * server process, which neither a settings document nor a form mutate can
 * reach.
 *
 * `POST api/aishell/credentials/reset` -> what the server cleared
 *
 * ## Why failures are HTTP statuses here, unlike the permission route
 *
 * The permission route answers 200 with `{ ok: false, error }` so a chip can
 * render "the switch did not take" without special-casing transport errors.
 * This route is different in kind: it has no request body to validate (a
 * malformed request cannot happen), it is called by a form that already
 * reports a per-action error, and its caller treats any non-2xx as "the reset
 * did not happen". There is exactly one success shape and one failure shape,
 * and folding them into a 200 would only make the caller check a flag to learn
 * what the status code already said.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/credential-route
 */

import { resetCredentials, type CredentialResetResult } from './credential.ts'

/** Route path, mounted under the host's authenticated `/api` fence. */
export const CREDENTIAL_RESET_PATH = '/api/aishell/credentials/reset'

/** What this route needs from the surrounding plugin. */
export interface CredentialRouteDeps {
  /** The plugin's MCP client, or `undefined` before the connection is up. */
  readonly client: () => { request: unknown } | undefined
  /**
   * Revive the connection when it is down, before the route reports
   * unavailable — same contract as the permission route's `revive`.
   */
  readonly revive?: () => Promise<{ request: unknown } | undefined>
}

/** Successful response: what the server reported clearing. */
export interface CredentialResetStatus extends CredentialResetResult {
  readonly ok: true
}

/** Failed response. */
export interface CredentialResetFailure {
  readonly ok: false
  /**
   * Human-readable reason, rendered verbatim by the client's form.
   *
   * English, like every thrown or returned message in this repo's host halves.
   * That is a deliberate uniformity rather than a per-message judgement: the
   * browser half owns localized copy through its own `t`, and a server string
   * cannot reach that seat, so mixing languages here would mean a Chinese user
   * sees a localized fallback in one branch and an English server message in
   * the other, for the same failure.
   */
  readonly error: string
}

/**
 * Reset this plugin's scope's stored credentials on the server.
 *
 * @param deps - route collaborators.
 * @returns the server's report, or a failure with its own status.
 */
export async function resetStoredCredentials(deps: CredentialRouteDeps): Promise<Response> {
  let client = deps.client()
  if (client === undefined) client = await deps.revive?.()
  if (client === undefined) {
    return Response.json(
      { ok: false, error: 'MCP server is not connected; cannot clear the server credentials' } satisfies CredentialResetFailure,
      { status: 503 },
    )
  }
  try {
    const result = await resetCredentials(client as never)
    return Response.json({ ok: true, ...result } satisfies CredentialResetStatus)
  } catch (error) {
    // A server older than `credential/reset` answers "Method not found", which
    // is not a user error. It is still a failure — the credentials are still
    // there — so it is reported as one, with the server's own words kept.
    return Response.json(
      {
        ok: false,
        error: `Failed to clear the server credentials: ${error instanceof Error ? error.message : String(error)}`,
      } satisfies CredentialResetFailure,
      { status: 502 },
    )
  }
}
