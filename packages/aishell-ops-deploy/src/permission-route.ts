/**
 * Host route for the permission mode switch.
 *
 * The composer chip and the Settings section live in the browser; the mode
 * lives in the MCP server process. Neither the settings document nor a form
 * mutate can reach across that gap (a settings write runs inside an HMR
 * transaction, and the server is not a settings consumer), so this route
 * carries the toggle the same way the credential route carries secrets: an
 * authenticated browser-to-host HTTP round trip.
 *
 * `GET  api/aishell/permission` -> current mode
 * `POST api/aishell/permission` <- { mode } -> the applied change
 *
 * ## Errors are reported, not thrown
 *
 * The route answers 200 with `{ ok: false, error }` for a server-side failure
 * so the chip can show the message. Only a malformed request earns a 4xx. An
 * unreachable server is a state the user should see ("the switch did not
 * take"), not a transport error the browser half has to special-case.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/permission-route
 */

import {
  readPermissionMode,
  writePermissionMode,
  PERMISSION_MODES,
  type PermissionMode,
  type PermissionModeState,
  type PermissionModeChange,
} from './permission.ts'

/** Route path, mounted under the host's authenticated `/api` fence. */
export const PERMISSION_PATH = '/api/aishell/permission'

/** What this route needs from the surrounding plugin. */
export interface PermissionRouteDeps {
  /** The plugin's MCP client, or `undefined` before the connection is up. */
  readonly client: () => { request: unknown } | undefined
  /**
   * Revive the connection when it is down, before the route reports
   * unavailable. Called once per request; `undefined` means no client could
   * be revived. This is what turns "one failed spawn at startup" back into
   * a working switch — the UI polls, and each poll is a legitimate reason
   * to retry what activation could not achieve.
   */
  readonly revive?: () => Promise<{ request: unknown } | undefined>
  /** Called after a mode change so other surfaces can refresh. */
  readonly notifyChanged?: (mode: PermissionMode) => void
}

/** A successful response: the mode the server reported. */
export interface PermissionStatus extends PermissionModeState {
  readonly ok: true
}

/**
 * A failed response.
 *
 * Deliberately carries no `mode`, `default`, or `writable`. A request that
 * could not be answered must not be answered with a guess: a fabricated
 * `mode: 'read_only'` would render as a working, locked-down switch when the
 * link is in fact broken. The client shows an unavailable state instead, which
 * is the only honest rendering of "we do not know".
 */
export interface PermissionFailure {
  readonly ok: false
  /** Human-readable reason, in the UI's language. */
  readonly error: string
}

/** JSON response helper. */
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

/**
 * Read the mode from the server.
 *
 * @param deps - route collaborators.
 * @returns the current mode, or a failure whose `error` is English diagnostic
 *          text for the network tab and the server log — the client half reads
 *          only `ok`/`mode` and renders its own localized copy for a person.
 */
export async function getMode(deps: PermissionRouteDeps): Promise<Response> {
  let client = deps.client()
  if (client === undefined) client = await deps.revive?.()
  if (client === undefined) {
    return json({
      ok: false,
      error: 'MCP server is not connected; permission mode is unavailable',
    } satisfies PermissionFailure)
  }
  try {
    const state = await readPermissionMode(client as never)
    return json({ ok: true, ...state } satisfies PermissionStatus)
  } catch (error) {
    return json({
      ok: false,
      error: `Failed to read permission mode: ${error instanceof Error ? error.message : String(error)}`,
    } satisfies PermissionFailure)
  }
}

/**
 * Apply a mode to the server.
 *
 * @param deps - route collaborators.
 * @param request - the incoming POST; its body carries `{ mode }`.
 * @returns the applied change, or a failure in the same English diagnostic
 *          form as {@link getMode}.
 */
export async function setMode(deps: PermissionRouteDeps, request: Request): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ ok: false, error: 'Request body is not valid JSON.' }, 400)
  }

  const mode = (body as { mode?: unknown } | null | undefined)?.mode
  if (typeof mode !== 'string' || !(PERMISSION_MODES as readonly string[]).includes(mode)) {
    return json(
      { ok: false, error: `mode must be one of: ${PERMISSION_MODES.join(', ')}` },
      400,
    )
  }

  let client = deps.client()
  if (client === undefined) client = await deps.revive?.()
  if (client === undefined) {
    return json({ ok: false, error: 'MCP server is not connected; cannot change permission mode' })
  }

  try {
    const change: PermissionModeChange = await writePermissionMode(client as never, mode as PermissionMode)
    deps.notifyChanged?.(change.mode)
    return json({ ok: true, ...change })
  } catch (error) {
    return json({
      ok: false,
      error: `Failed to change permission mode: ${error instanceof Error ? error.message : String(error)}`,
    })
  }
}

/**
 * Build the route handlers.
 *
 * @param deps - route collaborators.
 * @returns handlers for the fetch registry.
 */
export function createPermissionRoutes(deps: PermissionRouteDeps): {
  get: () => Promise<Response>
  set: (request: Request) => Promise<Response>
} {
  return {
    get: () => getMode(deps),
    set: (request: Request) => setMode(deps, request),
  }
}