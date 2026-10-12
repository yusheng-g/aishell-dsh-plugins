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
 * ## How the server is launched
 *
 * See `./server-launch.ts`: by default the packaged server is resolved as a
 * dependency of this plugin (the offline payload installs it beside us) and
 * run under the host's own Node runtime — no system Node/npx, no PATH, no
 * network. `config.command`/`config.args` remain the explicit override.
 *
 * ## Connection supervision
 *
 * See `./supervisor.ts`: one live client, revived on demand by the routes
 * (a dead connection is retried before the UI is told "unavailable") and by
 * a small background retry series during startup.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.connection merge (the authenticated fetch registry).
import type {} from '@deepseek-ai/dsh-client-connection'
import type { CredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { createCredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { CredentialClient, type HostCredentials } from './client.ts'
import { resolveServerLaunch } from './server-launch.ts'
import { ConnectionSupervisor } from './supervisor.ts'
import { syncTools, type ToolDisposers } from './tools.ts'
import { createPermissionRoutes, PERMISSION_PATH } from './permission-route.ts'
import { registerPermissionPolicyContext } from './permission-context.ts'
import { CREDENTIAL_RESET_PATH, resetStoredCredentials } from './credential-route.ts'
import { createCredentialPrompter } from './credential-prompt.ts'
import { readPermissionMode, type PermissionMode, type PermissionModeState } from './permission.ts'

/** Plugin config. */
export interface Config {
  /**
   * Command that launches the MCP server. Default: the host's own Node
   * runtime (`process.execPath`, Electron-as-Node in the desktop app) running
   * the server package installed beside this plugin — no PATH lookup, no
   * system Node/npx, no network. Override for debugging (e.g. `'npx'`).
   */
  readonly command?: string
  /**
   * Args for the launch command. Default: the resolved entry of the packaged
   * server. Overriding `command` alone keeps this default's semantics
   * meaningless — set both together.
   */
  readonly args?: readonly string[]
  /** Credential store service name; defaults to `'aishell-dsh'`. */
  readonly keyringService?: string
  /** Region passed to the server; defaults to `'cn-north-4'`. */
  readonly defaultRegion?: string
  /**
   * Credential scope this plugin claims on the MCP server; defaults to
   * `'aishell-dsh'`. Separates DSH's stored credentials from every other
   * client of the same server on this machine. Must match the server's scope
   * grammar (1-64 chars of [a-z0-9_-], starting with a letter or digit).
   */
  readonly credentialScope?: string
  /** Per-call timeout in milliseconds for MCP tools. */
  readonly toolCallTimeoutMs?: number
}

/** Namespace this server's tools are registered under: `mcp__<serverName>__<tool>`. */
const SERVER_NAME = 'huaweicloud-ops-deploy'

/** Credential-store account names — shared with aishell-llm / aishell-credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

/** Region env var read by the huaweicloud-ops-deploy MCP server. */
const REGION_ENV = 'HW_REGION_NAME'
/**
 * Credential-scope env var read by the MCP server. Not a DSH-wide name: this
 * is one server's own knob, and the server namespaces it to stay clear of
 * other servers' variables in a shared client config.
 *
 * The server validates this and refuses to start on a bad value, so
 * {@link resolveCredentialScope} mirrors the rule here — see its doc for why
 * duplicating the check is worthwhile.
 */
const CREDENTIAL_SCOPE_ENV = 'HUAWEICLOUD_OPS_DEPLOY_CREDENTIAL_SCOPE'
/** Scope DSH claims by default: its own, so it never shares `default`. */
const DEFAULT_CREDENTIAL_SCOPE = 'aishell-dsh'
/** The server's accepted scope grammar; the server is the authority on this. */
const SCOPE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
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
 * AK and SK are read as a pair (matching aishell-llm /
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

/**
 * Resolve and validate the credential scope this plugin hands the server.
 *
 * The server checks this value too and refuses to start on a bad one, so this
 * is a deliberate second check rather than the only one. The reason is the
 * failure mode, not correctness: `connect()` above is allowed to fail softly
 * (a slow first `npx` download must not take down plugin activation), so a
 * rejected scope would surface as one connection warning among many, with the
 * real cause — a mistyped scope — left for the operator to guess. Failing
 * here names the value and the rule at the point of configuration.
 *
 * The grammar mirrors `src/auth/scope.ts` in the server package. That file is
 * the authority; if the two ever disagree, the server's answer is the one
 * that decides, and this check is what needs updating.
 *
 * @param scope - configured scope, or `undefined` for the default.
 * @returns the scope to pass to the server.
 * @throws when the value does not match the server's grammar.
 */
function resolveCredentialScope(scope: string | undefined): string {
  if (scope === undefined) return DEFAULT_CREDENTIAL_SCOPE
  const normalized = scope.trim().toLowerCase()
  if (!SCOPE_PATTERN.test(normalized)) {
    throw new Error(
      `aishell-ops-deploy: credentialScope ${JSON.stringify(scope)} is not valid — ` +
        `expected 1-64 characters of [a-z0-9_-], starting with a letter or digit ` +
        `(for example "${DEFAULT_CREDENTIAL_SCOPE}" or "claude-code").`,
    )
  }
  return normalized
}

export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const store = createCredentialsStore(
    config.keyringService ? { service: config.keyringService } : {},
  )
  const region = config.defaultRegion ?? DEFAULT_REGION
  // Validated before the spawn so a bad value is a plugin error, not a
  // connection warning; see resolveCredentialScope.
  const credentialScope = resolveCredentialScope(config.credentialScope)
  const logger = ctx.logger('aishell-ops-deploy')

  // Asks the person for credentials when the store has none, by emitting
  // `aishell/credential-request` for the credentials package's browser half to
  // render. Owned here because this package owns the MCP connection — it is the
  // only thing that knows the server wants credentials.
  const prompts = createCredentialPrompter(ctx, region)

  // How the server is launched. Explicit config wins verbatim (the npx escape
  // hatch); the default resolves the packaged server beside this plugin and
  // runs it under the host's own Node — no PATH, no system Node, no network.
  // A resolution failure throws with the remedy in the message: activation
  // has not spent anything yet, and the named-plugin error is worth more than
  // a soft connection warning the operator cannot act on. An overridden
  // command without args is rejected too: the packaged-entry default args
  // under a custom command would spawn nonsense (`npx <entry.js>`).
  if (config.command !== undefined && config.args === undefined) {
    throw new Error(
      `aishell-ops-deploy: config.command ${JSON.stringify(config.command)} is set without config.args — ` +
        `set both together (the packaged-entry default args only apply to the packaged launch).`,
    )
  }
  const launch = config.command === undefined
    ? resolveServerLaunch()
    : {
      command: config.command,
      args: [...(config.args ?? [])] as readonly string[],
      env: {} as Record<string, string>,
    }

  const launchDescription = [
    launch.command,
    ...launch.args,
  ].join(' ')

  let disposers: ToolDisposers = new Map()
  let mode: PermissionMode | undefined

  // The supervised connection. One live client; `acquire()` revives on
  // demand (routes call it before reporting unavailable) and the startup
  // retry series heals transient first failures without the UI being open.
  const supervisor = new ConnectionSupervisor({
    log: logger,
    launchDescription,
    createClient: () => new CredentialClient({
      command: launch.command,
      args: launch.args,
      // Region, the credential scope, and (for the packaged launch) the
      // Electron-as-Node switch — no credentials. They are elicited at call
      // time; see the module doc. The scope keeps DSH's stored credentials
      // separate from every other client of this server on this machine, so
      // clearing them here cannot leave another client's copy serving DSH's
      // requests (or the reverse).
      env: {
        [REGION_ENV]: region,
        [CREDENTIAL_SCOPE_ENV]: credentialScope,
        ...launch.env,
      },
      readCredentials: () => readCredentials(store, region),
      requestCredentials: prompts.request,
    }),
    onConnected: async (client) => {
      disposers = await syncTools(client, ctx, {
        registrationFailure: 'contain',
        serverName: SERVER_NAME,
        toolCallTimeoutMs: config.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS,
      }, disposers)
      logger.info(`registered ${disposers.size} MCP tool(s)`)

      // The mode snapshot the prompt context reads is refreshed here on every
      // (re)connection — a revived server process starts in its own default,
      // and announcing the previous process's mode would be a lie.
      const state: PermissionModeState = await readPermissionMode(client)
      mode = state.mode
      logger.info(`permission mode: ${state.mode} (default ${state.default})`)
    },
  })

  ctx.effect(() => () => {
    for (const dispose of disposers.values()) dispose()
    // R2 (desktop review): the supervisor closes the live connection (ending
    // the server child's stdin) before the host tears down.
    supervisor.dispose()
  }, 'aishell-ops-deploy: MCP connection')

  // Permission mode. The mode itself lives in the MCP server process (it is
  // out-of-band state the model must not see or set); this route is the browser
  // half's only way to read and change it. Registered unconditionally: an
  // unconnected server answers with an error the UI can display, which is more
  // useful than a chip that silently does nothing.
  const routes = createPermissionRoutes({
    client: () => supervisor.currentClient(),
    revive: () => supervisor.acquire(),
    notifyChanged: (next) => { mode = next },
  })
  registerPermissionPolicyContext(ctx, () => mode)
  ctx.effect(() => ctx.connection.fetch.register({
    path: PERMISSION_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request: Request): Promise<Response> => (
      request.method === 'GET' ? routes.get() : routes.set(request)
    ),
  }), 'aishell-ops-deploy: permission route')

  // Credential reset. The MCP server keeps its own store, scoped to this
  // plugin; clearing credentials in Settings must reach it too, or a cleared
  // client keeps working off the server's copy — the failure this route
  // exists to fix. Same relay as the permission mode: out-of-band state in
  // the server process, reached over this plugin's own MCP connection.
  ctx.effect(() => ctx.connection.fetch.register({
    path: CREDENTIAL_RESET_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (): Promise<Response> => resetStoredCredentials({
      client: () => supervisor.currentClient(),
      revive: () => supervisor.acquire(),
    }),
  }), 'aishell-ops-deploy: credential reset route')

  // The first connection attempt. Soft by design: a dead server must not
  // take down plugin activation — the routes are already registered and will
  // revive it on demand, and the background retry series is armed by start().
  await supervisor.start()
}
