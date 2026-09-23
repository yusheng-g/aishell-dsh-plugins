/**
 * aishell ops-deploy plugin.
 *
 * Mounts the huaweicloud-ops-deploy MCP server onto DSH so every agent that
 * carries this plugin gains Huawei Cloud infrastructure tools (Terraform
 * workflows, OpenAPI calls, resource inventory, cost estimates) out of the
 * box. The MCP server is a stdio subprocess; DSH's official
 * `@deepseek-ai/dsh-mcp-client` connects to it and registers the server's
 * tools on `ctx.tools` — no per-tool bridging is needed here.
 *
 * Credentials are read from the aishell credential store (OS keyring with
 * memory fallback) — the same store aishell-tokenhub and aishell-credentials
 * use. The AK/SK/SecurityToken strings are resolved in `apply()` and passed
 * straight into the dsh-mcp-client `env` as plain string values. This avoids
 * the `!!js process.env.XXX` form entirely: there is no Loader expression to
 * evaluate, so no activation-order race between this plugin and the credential
 * store. The MCP server signs requests internally; AK/SK never reach the LLM.
 *
 * The env is a snapshot taken when `apply()` runs. If the user later changes
 * AK/SK in aishell-credentials, reload this plugin (edit its cordis.patch.yml
 * row to trigger HMR, or restart) for the new credentials to take effect.
 *
 * @module @huaweicloud/aishell-dsh-ops-deploy
 */

import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/cordis-plugin-loader'
import { createCredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'

/** Plugin config. */
export interface Config {
  /** Command that launches the MCP server. Default: `'npx'`. */
  readonly command?: string
  /** Args for the launch command. Default pulls the server via npx. */
  readonly args?: readonly string[]
  /** Credential store service name; defaults to `'aishell-dsh'`. */
  readonly keyringService?: string
  /** Default region when no credential is stored; defaults to `'cn-north-4'`. */
  readonly defaultRegion?: string
}

/** The npm package this plugin launches as a stdio MCP server. */
const MCP_SERVER_PACKAGE = '@huaweidevtools/mcp-huaweicloud-ops-deploy'
/** DSH's official MCP server connector. Pulled in via the aishell-base bundle. */
const MCP_CLIENT_PACKAGE = '@deepseek-ai/dsh-mcp-client'

/** Credential-store account names — shared with aishell-tokenhub / aishell-credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'
/** Region env var read by the huaweicloud-ops-deploy MCP server. */
const REGION_ENV = 'HW_REGION_NAME'

export const name = 'aishell-ops-deploy'
// inject ['loader']: ctx.loader.create needs the Loader service ready. Loader
// mounts early in boot(), before the tools service, so this plugin activates
// before dsh-mcp-client (inject ['tools']). The order does not matter for
// correctness here — env values are resolved in apply() before create() runs.
export const inject = ['loader']

export function apply(ctx: Context, config: Config = {}): void {
  const store = createCredentialsStore(
    config.keyringService ? { service: config.keyringService } : {},
  )

  // AK/SK are read as a pair (matching aishell-tokenhub / aishell-credentials):
  // missing either means neither is injected, so the MCP server never receives
  // half a credential. SecurityToken is optional — attached only when present.
  const ak = store.get(AK_ACCOUNT)
  const sk = store.get(SK_ACCOUNT)
  const token = store.get(TOKEN_ACCOUNT)
  const service = config.keyringService ?? 'aishell-dsh'

  const env: Record<string, string> = {
    [REGION_ENV]: config.defaultRegion ?? 'cn-north-4',
  }
  if (ak && sk) {
    env.HW_ACCESS_KEY = ak
    env.HW_SECRET_KEY = sk
    if (token) env.HW_SECURITY_TOKEN = token
  } else {
    // Credentials absent or backend unreachable: the store's get() returns
    // undefined either way. Don't block startup (failOnStartupError stays off
    // so the auth tool can elicit credentials at call time), but surface a
    // warning so the failure isn't silent — "tools visible, auth fails on call."
    const logger = (ctx as { logger?: { warn?: (message: string) => void } }).logger
    const warn = logger?.warn ?? console.warn
    warn(
      `aishell-ops-deploy: HW_ACCESS_KEY/HW_SECRET_KEY not found in credential store `
      + `(service "${service}"); MCP tools will fail at call time until credentials are stored.`,
    )
  }

  // Programmatically mount dsh-mcp-client — same activation path as a static
  // cordis.patch.yml row (EntryGroup.create → entry.update → init/start).
  // create()'s type omits `id`, but the runtime honors a stable id when given,
  // so cast to keep logs/dump-config readable. Not awaited: the entry settles
  // asynchronously and boot()'s loader.await() waits for the whole tree. With
  // failOnStartupError off, a missing npx or slow first download won't block
  // agent startup — the auth tool can elicit credentials at call time instead.
  void ctx.loader.create({
    id: 'mcp-huaweicloud-ops-deploy',
    name: MCP_CLIENT_PACKAGE,
    config: {
      serverName: 'huaweicloud-ops-deploy',
      transport: 'stdio',
      command: config.command ?? 'npx',
      args: [...(config.args ?? ['-y', MCP_SERVER_PACKAGE])],
      env,
      failOnStartupError: false,
    },
  } as Parameters<typeof ctx.loader.create>[0])
}
