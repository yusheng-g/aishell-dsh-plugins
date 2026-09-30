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
 * A stdio child's environment is fixed at spawn, so rotating credentials in
 * aishell-credentials cannot reach the running subprocess. This plugin listens
 * for `aishell/credentials-updated` and restarts the mcp-client entry with a
 * freshly built env, which is the only way to hand the child new values. The
 * restart is skipped when the env is unchanged, since the Loader's own
 * comparison treats a no-op update as no work.
 *
 * @module @huaweicloud/aishell-dsh-ops-deploy
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.loader merge and the Entry / EntryOptions types.
import type { Entry, EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { createCredentialsStore, type CredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The stored Huawei Cloud credentials changed — a verified save, or a
     * clear. Emitted by `aishell-credentials`, which owns credential
     * management and is the only plugin that writes the store.
     *
     * Consumed here because a stdio child's environment is fixed at spawn: a
     * rotation cannot reach the running MCP subprocess any other way. The
     * event carries no value, so a secret can never ride on it; listeners read
     * the credential store themselves.
     *
     * @mode emit
     */
    'aishell/credentials-updated'(): void
  }
}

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
/** Stable Loader entry id of the mcp-client instance this plugin owns. */
const MCP_ENTRY_ID = 'mcp-huaweicloud-ops-deploy'

/** Credential-store account names — shared with aishell-tokenhub / aishell-credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'
/** Region env var read by the huaweicloud-ops-deploy MCP server. */
const REGION_ENV = 'HW_REGION_NAME'
/** Default Huawei Cloud region when the plugin config names none. */
const DEFAULT_REGION = 'cn-north-4'

export const name = 'aishell-ops-deploy'
// inject ['loader']: ctx.loader.create needs the Loader service ready. Loader
// mounts early in boot(), before the tools service, so this plugin activates
// before dsh-mcp-client (inject ['tools']). The order does not matter for
// correctness here — env values are resolved in apply() before create() runs.
export const inject = ['loader']

/**
 * Build the MCP child's environment from the current credential store.
 *
 * AK and SK are read as a pair (matching aishell-tokenhub / aishell-credentials):
 * missing either means neither is injected, so the MCP server never receives
 * half a credential. SecurityToken is optional — attached only when present.
 *
 * @param store - credential store to read from.
 * @param defaultRegion - region to pass when the plugin config names none.
 * @returns the env handed to the stdio child.
 */
function buildEnv(store: CredentialsStore, defaultRegion: string): Record<string, string> {
  const ak = store.get(AK_ACCOUNT)
  const sk = store.get(SK_ACCOUNT)
  const token = store.get(TOKEN_ACCOUNT)
  const env: Record<string, string> = { [REGION_ENV]: defaultRegion }
  if (ak && sk) {
    env.HW_ACCESS_KEY = ak
    env.HW_SECRET_KEY = sk
    if (token) env.HW_SECURITY_TOKEN = token
  }
  return env
}

/** Structural equality for two child environments (both are flat string maps). */
function envEquals(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

export function apply(ctx: Context, config: Config = {}): void {
  const store = createCredentialsStore(
    config.keyringService ? { service: config.keyringService } : {},
  )
  const service = config.keyringService ?? 'aishell-dsh'
  const defaultRegion = config.defaultRegion ?? DEFAULT_REGION

  const env = buildEnv(store, defaultRegion)
  if (!env.HW_ACCESS_KEY) {
    // Credentials absent or backend unreachable: the store's get() returns
    // undefined either way. Don't block startup (failOnStartupError stays off
    // so the auth tool can elicit credentials at call time), but surface a
    // warning so the failure isn't silent — "tools visible, auth fails on call."
    ctx.logger('aishell-ops-deploy').warn(
      `HW_ACCESS_KEY/HW_SECRET_KEY not found in credential store `
      + `(service "${service}"); MCP tools will fail at call time until credentials are stored.`,
    )
  }

  /** The mcp-client entry options, sharing one shape between create and restart. */
  const entryOptions = (childEnv: Record<string, string>): EntryOptions => ({
    id: MCP_ENTRY_ID,
    name: MCP_CLIENT_PACKAGE,
    config: {
      serverName: 'huaweicloud-ops-deploy',
      transport: 'stdio',
      command: config.command ?? 'npx',
      args: [...(config.args ?? ['-y', MCP_SERVER_PACKAGE])],
      env: childEnv,
      failOnStartupError: false,
    },
  })

  /** Find the live mcp-client entry this plugin owns, if it is still mounted. */
  const findEntry = (): Entry | undefined => {
    for (const entry of ctx.loader.entries()) {
      if (entry.id === MCP_ENTRY_ID) return entry
    }
    return undefined
  }

  // Programmatically mount dsh-mcp-client — same activation path as a static
  // cordis.patch.yml row (EntryGroup.create → entry.update → init/start). A
  // stable id is honored by the runtime, so logs stay readable. Not awaited:
  // the entry settles asynchronously and boot()'s loader.await() waits for the
  // whole tree. With failOnStartupError off, a missing npx or a slow first
  // download won't block agent startup — the auth tool can elicit credentials
  // at call time instead.
  void ctx.loader.create(entryOptions(env))

  /**
   * Rebuild the child env after a credential rotation.
   *
   * A stdio child cannot be told about new credentials, so the only way to hand
   * them over is to replace the process: `Entry.update` sees a changed `env`
   * (a non-volatile field of mcp-client's schema), which disposes the old
   * fiber — killing the child — and starts a new one with the new env. The
   * Loader's own comparison means an update with an identical env does no work,
   * so a clear-then-restore cycle cannot cause a needless restart.
   *
   * The entry may be gone (a failed start, or an HMR reload of this plugin's
   * parent); in that case the mount is re-created instead.
   */
  const restart = (): void => {
    const next = buildEnv(store, defaultRegion)
    const entry = findEntry()
    if (!entry) {
      void ctx.loader.create(entryOptions(next))
      return
    }
    const current = (entry.options.config as { env?: Record<string, string> } | undefined)?.env ?? {}
    if (envEquals(current, next)) return
    ctx.logger('aishell-ops-deploy').info(
      'credentials changed; restarting the MCP server with the new environment',
    )
    void entry.update(entryOptions(next)).catch((error: unknown) => {
      ctx.logger('aishell-ops-deploy').warn(error)
    })
  }

  ctx.on('aishell/credentials-updated', restart)
}
