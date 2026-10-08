/**
 * aishell ops-deploy plugin.
 *
 * Mounts the huaweicloud-ops-deploy MCP server onto DSH so every agent that
 * carries this plugin gains Huawei Cloud infrastructure tools (Terraform
 * workflows, OpenAPI calls, resource inventory, cost estimates) out of the
 * box.
 *
 * ## Why this plugin owns its own MCP connection
 *
 * It does not mount `@deepseek-ai/dsh-mcp-client`. That connector cannot carry
 * credentials on a 2026-07-28 connection — it builds its `Client` with
 * `capabilities: {}` and never passes `allowInputRequired`, so the server's
 * `auth` tool has no way to ask for them and falls back to reading
 * `HW_ACCESS_KEY` from the environment. An environment is fixed when the child
 * is spawned, which makes a credential change require killing and re-spawning
 * the server, briefly unregistering every tool.
 *
 * See `./client.ts` for the mechanism this plugin uses instead: the server
 * asks, and this side answers from the credential store without a form. Tool
 * discovery and registration still go through the SDK's own `syncTools`, so
 * names, schemas, and result projection are identical to the official
 * connector's.
 *
 * ## Beta channel
 *
 * The server is pulled from its `beta` dist-tag. The credential elicitation
 * path on the 2026-07-28 era first shipped there (0.0.1-beta.4); `latest`
 * still probes client capabilities through the deprecated
 * `Server.getClientCapabilities()` and answers `server not initialized` on
 * that era. Move to `latest` once the release line catches up.
 *
 * @module @huaweicloud/aishell-dsh-ops-deploy
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.connection merge (the authenticated fetch registry).
import type {} from '@deepseek-ai/dsh-client-connection'
import type { CredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'
import { createCredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'
import { CredentialClient, type HostCredentials } from './client.ts'
import { syncTools, type ToolDisposers } from './tools.ts'
import { createPermissionRoutes, PERMISSION_PATH } from './permission-route.ts'
import { readPermissionMode, type PermissionModeState } from './permission.ts'

/** Plugin config. */
export interface Config {
  /** Command that launches the MCP server. Default: `'npx'`. */
  readonly command?: string
  /** Args for the launch command. Default pulls the server via npx. */
  readonly args?: readonly string[]
  /** Credential store service name; defaults to `'aishell-dsh'`. */
  readonly keyringService?: string
  /** Region passed to the server; defaults to `'cn-north-4'`. */
  readonly defaultRegion?: string
  /** Per-call timeout in milliseconds for MCP tools. */
  readonly toolCallTimeoutMs?: number
}

/** The npm package this plugin launches as a stdio MCP server. */
const MCP_SERVER_PACKAGE = '@huaweidevtools/mcp-huaweicloud-ops-deploy'
/**
 * Dist-tag the server is pulled from. `beta` carries the credential
 * elicitation work on the 2026-07-28 era; switch to `latest` once that ships
 * to the release line.
 */
const MCP_SERVER_TAG = 'beta'
/** Namespace this server's tools are registered under: `mcp__<serverName>__<tool>`. */
const SERVER_NAME = 'huaweicloud-ops-deploy'

/** Credential-store account names — shared with aishell-tokenhub / aishell-credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

/** Region env var read by the huaweicloud-ops-deploy MCP server. */
const REGION_ENV = 'HW_REGION_NAME'
/** Default Huawei Cloud region when the plugin config names none. */
const DEFAULT_REGION = 'cn-north-4'
/** Default per-call timeout for MCP tools. */
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000

export const name = 'aishell-ops-deploy'
// inject ['tools']: syncTools registers definitions on the tool registry, so
// it must be provided before this plugin activates.
// inject ['connection']: the permission route registers on the host's
// authenticated fetch registry.
export const inject = ['tools', 'connection']

/**
 * Read the current credentials from the store.
 *
 * AK and SK are read as a pair (matching aishell-tokenhub /
 * aishell-credentials): missing either means no credentials, so the server is
 * never offered half a pair. The SecurityToken is optional.
 *
 * Called per elicitation, not once at startup — that is what lets a credential
 * changed in the UI apply to the next tool call.
 */
function readCredentials(store: CredentialsStore, region: string): HostCredentials | undefined {
  const ak = store.get(AK_ACCOUNT)
  const sk = store.get(SK_ACCOUNT)
  if (!ak || !sk) return undefined
  const securityToken = store.get(TOKEN_ACCOUNT)
  return {
    ak,
    sk,
    region,
    ...(securityToken === undefined ? {} : { securityToken }),
  }
}

export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const store = createCredentialsStore(
    config.keyringService ? { service: config.keyringService } : {},
  )
  const region = config.defaultRegion ?? DEFAULT_REGION
  const logger = ctx.logger('aishell-ops-deploy')

  const connection = new CredentialClient({
    command: config.command ?? 'npx',
    args: [...(config.args ?? ['-y', `${MCP_SERVER_PACKAGE}@${MCP_SERVER_TAG}`])],
    // Region and process basics only — no credentials. They are elicited at
    // call time; see the module doc.
    env: { [REGION_ENV]: region },
    readCredentials: () => readCredentials(store, region),
  })

  // The connector supervises its own reconnects; this simple form does not, so
  // a dropped connection surfaces as tool-call failures rather than a silent
  // reconnect loop. Startup failures are logged, not thrown: a slow first
  // `npx` download must not take down plugin activation.
  try {
    await connection.connect()
    logger.info(`connected to ${MCP_SERVER_PACKAGE}@${MCP_SERVER_TAG} (protocol ${connection.negotiatedVersion() ?? 'unknown'})`)
  } catch (error) {
    logger.warn(`initial connection to the MCP server failed: ${String(error)}`)
  }

  let disposers: ToolDisposers = new Map()
  try {
    disposers = await syncTools(connection.client, ctx, {
      registrationFailure: 'contain',
      serverName: SERVER_NAME,
      toolCallTimeoutMs: config.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS,
    }, disposers)
    logger.info(`registered ${disposers.size} MCP tool(s)`)
  } catch (error) {
    logger.warn(`tool synchronization failed: ${String(error)}`)
  }

  ctx.effect(() => () => {
    for (const dispose of disposers.values()) dispose()
    void connection.close()
  }, 'aishell-ops-deploy: MCP connection')

  // Permission mode switch. The mode itself lives in the MCP server process
  // (it is out-of-band state the model must not see or set); this route is the
  // browser half's only way to read and change it. Registered unconditionally:
  // an unconnected server answers with an error the UI can display, which is
  // more useful than a chip that silently does nothing.
  const routes = createPermissionRoutes({ client: () => connection.client })
  ctx.effect(() => ctx.connection.fetch.register({
    path: PERMISSION_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request: Request): Promise<Response> => (
      request.method === 'GET' ? routes.get() : routes.set(request)
    ),
  }), 'aishell-ops-deploy: permission route')

  // Report the mode the server started in. It is `read_only` unless the
  // operator set HW_DEFAULT_PERMISSION on this process, and that env var is
  // deliberately not passed to the child — see the config note above.
  try {
    const state: PermissionModeState = await readPermissionMode(connection.client)
    logger.info(`permission mode: ${state.mode} (default ${state.default})`)
  } catch (error) {
    logger.warn(`could not read the initial permission mode: ${String(error)}`)
  }
}
