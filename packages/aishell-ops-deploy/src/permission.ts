/**
 * Bridge to the MCP server's permission mode.
 *
 * The read-only / read-write switch lives in the server process, not here: it
 * is out-of-band state that a person flips in the UI, and the server exposes
 * it as two custom MCP request methods rather than tools, so the model can
 * neither see the mode nor change it. This module is the client half — it
 * reads and writes that state over the plugin's own MCP connection.
 *
 * ## Why the schemas are hand-written
 *
 * The SDK accepts any Standard Schema for a custom method's params and result
 * ("Supports Zod v4, Valibot, ArkType, and other Standard Schema
 * implementations"), which needs nothing more than a `~standard.validate`
 * function. This package has no zod dependency, and adding one to describe two
 * string enums is not worth the install. The validators below are the whole
 * requirement: a tagged object that checks one field against a literal list.
 *
 * @module @huaweicloud/aishell-dsh-ops-deploy/permission
 */

import type { Client } from '@modelcontextprotocol/client'

/** The two modes, spelled as the server spells them on the wire. */
export const PERMISSION_MODES = ['read_only', 'read_write'] as const

/** One permission mode. */
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** Result of `permission/get_mode`. */
export interface PermissionModeState {
  /** Mode now in effect. */
  readonly mode: PermissionMode
  /** Mode this server process started in. */
  readonly default: PermissionMode
  /** Whether mutations are currently permitted. */
  readonly writable: boolean
}

/** Result of `permission/set_mode`. */
export interface PermissionModeChange {
  /** Mode now in effect. */
  readonly mode: PermissionMode
  /** Mode before the call. */
  readonly previous: PermissionMode
  /** Whether the mode actually changed. */
  readonly changed: boolean
}

/** One issue from a Standard Schema validation. */
interface StandardIssue {
  readonly message: string
}

/** The subset of the Standard Schema interface the SDK consumes. */
interface StandardSchema<Output> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) =>
      | { readonly value: Output }
      | { readonly issues: readonly StandardIssue[] }
  }
}

/** MCP request method that reads the current mode. */
const GET_MODE = 'permission/get_mode'
/** MCP request method that sets the mode. */
const SET_MODE = 'permission/set_mode'

/**
 * Build a validator for a result carrying a `mode` field.
 *
 * Only the fields this client acts on are checked. An unexpected value for
 * `mode` is an issue rather than a silently coerced default: the caller
 * decides what an unusable answer means, and guessing "read-only" here would
 * make a broken connection look like a working, locked-down one.
 *
 * @param label - method name, for the issue message.
 * @returns a Standard Schema the SDK will validate the response with.
 */
function modeResultSchema<Output extends { readonly mode: PermissionMode }>(
  label: string,
): StandardSchema<Output> {
  return {
    '~standard': {
      version: 1,
      vendor: 'aishell-ops-deploy',
      validate: (value: unknown) => {
        const mode = (value as { mode?: unknown } | null | undefined)?.mode
        if (typeof mode !== 'string' || !(PERMISSION_MODES as readonly string[]).includes(mode)) {
          return {
            issues: [
              {
                message:
                  `${label} answered with mode=${JSON.stringify(mode)}; expected one of ` +
                  `${PERMISSION_MODES.join(' | ')}`,
              },
            ],
          }
        }
        return { value: value as Output }
      },
    },
  }
}

/** Validator for a `permission/get_mode` result. */
const GET_MODE_SCHEMA = modeResultSchema<PermissionModeState>(GET_MODE)
/** Validator for a `permission/set_mode` result. */
const SET_MODE_SCHEMA = modeResultSchema<PermissionModeChange>(SET_MODE)

/**
 * Read the server's current permission mode.
 *
 * @param client - the plugin's connected MCP client.
 * @returns the mode state as the server reports it.
 * @throws when the connection is gone or the server does not implement the
 *         method (an older server build).
 */
export async function readPermissionMode(client: Client): Promise<PermissionModeState> {
  return await client.request({ method: GET_MODE, params: {} }, GET_MODE_SCHEMA as never)
}

/**
 * Set the server's permission mode.
 *
 * @param client - the plugin's connected MCP client.
 * @param mode - the mode to apply.
 * @returns the change the server applied.
 * @throws when the connection is gone or the server does not implement the
 *         method.
 */
export async function writePermissionMode(
  client: Client,
  mode: PermissionMode,
): Promise<PermissionModeChange> {
  return await client.request(
    { method: SET_MODE, params: { mode } },
    SET_MODE_SCHEMA as never,
  )
}