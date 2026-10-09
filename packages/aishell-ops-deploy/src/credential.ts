/**
 * Bridge to the MCP server's credential reset.
 *
 * The stored credentials live in the MCP server process, under this plugin's
 * credential scope. The browser half's "clear credentials" reaches this
 * package's Host route; this module is the last hop, calling the server's
 * `credential/reset` custom method over the plugin's own MCP connection.
 *
 * Shape mirrors `permission.ts` deliberately — `permission/set_mode` and
 * `credential/reset` are both operator-facing custom methods that the model
 * can neither see nor call, and they are reached the same way.
 *
 * ## What a reset can and cannot clear
 *
 * Session memory, the scoped keychain entry, and the scoped fallback file. It
 * cannot clear `HW_ACCESS_KEY`-style env vars: those are set by this plugin in
 * the child's spawn config, and a running process cannot unset its own
 * environment for a child already spawned. The server reports that as
 * `env_active` rather than pretending the reset was complete — which is why
 * this plugin does not pass those variables (see `readCredentials` in
 * index.ts), and has nothing to report here.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/credential
 */

import type { Client } from '@modelcontextprotocol/client'
import type { StandardSchema } from './standard-schema.ts'

/** MCP request method that clears this scope's stored credentials. */
const RESET = 'credential/reset'

/** Result of `credential/reset`, as the server reports it. */
export interface CredentialResetResult {
  /** The scope whose stored credentials were removed. */
  readonly scope: string
  /** True if the keychain was reached and the delete ran. */
  readonly keychain: boolean
  /** True if the fallback file was deleted, or was already absent. */
  readonly file: boolean
  /**
   * True if the server process still sees `HW_ACCESS_KEY` etc. in its own
   * environment. This plugin never sets them, so a `true` here means the
   * server was launched by something else — or the child inherited them — and
   * the reset cleared only the persisted and session layers.
   */
  readonly env_active: boolean
}

/**
 * Validator for a `credential/reset` result.
 *
 * Every field this client reads is checked, and a wrong-shaped answer is an
 * issue rather than a coerced default: a caller that displayed "cleared" for a
 * response it could not parse would be reporting a state nothing confirmed.
 * `boolean` is checked strictly — `"false"` is a failed answer, not `true`.
 */
const RESET_SCHEMA: StandardSchema<CredentialResetResult> = {
  '~standard': {
    version: 1,
    vendor: 'aishell-ops-deploy',
    validate: (value: unknown) => {
      const candidate = value as Partial<Record<keyof CredentialResetResult, unknown>> | null | undefined
      const wrong = (['keychain', 'file', 'env_active'] as const).filter(
        field => typeof candidate?.[field] !== 'boolean',
      )
      if (typeof candidate?.scope !== 'string' || wrong.length > 0) {
        return {
          issues: [
            {
              message:
                `${RESET} answered with scope=${JSON.stringify(candidate?.scope)} and ` +
                `non-boolean ${wrong.length > 0 ? wrong.join(', ') : '(none)'}`,
            },
          ],
        }
      }
      return { value: candidate as CredentialResetResult }
    },
  },
}

/**
 * Clear this plugin's scope's stored credentials on the server.
 *
 * @param client - the plugin's connected MCP client.
 * @returns what the server cleared.
 * @throws when the connection is gone or the server does not implement the
 *         method (a build older than the one that added it).
 */
export async function resetCredentials(client: Client): Promise<CredentialResetResult> {
  return await client.request({ method: RESET, params: {} }, RESET_SCHEMA as never)
}
