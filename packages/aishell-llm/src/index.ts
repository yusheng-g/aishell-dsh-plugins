/**
 * aishell LLM gateway adapter plugin.
 *
 * Registers the `aishell` provider route on `ctx.llm`, routing model calls
 * through the aishell gateway. Every request is signed directly with the
 * user's AK/SK (SDK-HMAC-SHA256) — no intermediate API-key exchange. AK/SK
 * are read from the credential store (OS keyring with memory fallback) via
 * `createCredentialsStore`.
 *
 * Credential management (settings namespace + watch → store transfer) lives
 * in `aishell-credentials`; this plugin only consumes the stored credentials.
 *
 * This plugin also declares the `aishell` route in the configurable-provider
 * directory (`registerConfigurableProviders`), which is what the Models page
 * joins with live routes — and it carries a Config schema, without which the
 * settings mirror (and therefore the Models row) never lists this namespace.
 *
 * @module @huaweidevtools/aishell-dsh-llm
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the Fiber.entry merge (the Loader row whose id is this
// entry's settings namespace).
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { createCredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { GatewayAdapter } from './adapter.ts'

export type { GatewayAdapter, GatewayAdapterOptions } from './adapter.ts'

/** Default chat API base URL. */
const DEFAULT_BASE_URL = 'https://api.aishell.openbuildlab.com'

/** Plugin config. */
export interface Config {
  /** Chat API base URL. Default: the public aishell gateway. */
  readonly baseUrl: Volatile<string>
  /** Credential store service name; empty selects the default `'aishell-dsh'`. */
  readonly keyringService: Volatile<string | undefined>
}

/**
 * Settings schema for this entry.
 *
 * The schema exists for two reasons beyond configurability: the settings
 * mirror only lists namespaces whose plugin declares a Config, and the Models
 * page derives a provider row's existence from that listing — without a
 * schema, the `aishell` route registers its adapter but never shows up as a
 * configurable provider.
 */
export const Config = z.object({
  baseUrl: z.string().default(DEFAULT_BASE_URL).volatile(),
  keyringService: z.string().volatile(),
})

export const name = 'aishell-llm'
export const inject = ['llm']

/** The provider route this plugin owns. */
export const PROVIDER = 'aishell'

/** Human-readable provider name the Models page and pickers show. */
export const PROVIDER_DISPLAY_NAME = 'AI Shell (Huawei Cloud)'

export function apply(ctx: Context, config: Config): void {
  const keyringService = config.keyringService.get()
  const store = createCredentialsStore(
    keyringService === undefined || keyringService === '' ? {} : { service: keyringService },
  )
  const adapter = new GatewayAdapter({
    baseUrl: config.baseUrl.get(),
    keyring: store,
  })
  ctx.llm.registerAdapter([PROVIDER], adapter)
  // The configurable-provider directory is what the Models page joins with the
  // live routes: without this entry the page has no row for the route and no
  // settings address to edit it at. `settingsPath: []` marks the whole section
  // as the profile, the same shape `llm-deepseek-api-key` uses. No `apiKeyEnv`
  // field means the row asks for no key — credentials live in our own store,
  // managed by `aishell-credentials`, so the row answers "usable" on its live
  // adapter alone.
  ctx.llm.registerConfigurableProviders([
    {
      provider: PROVIDER,
      displayName: PROVIDER_DISPLAY_NAME,
      settingsNs: ctx.fiber.entry?.options.id ?? name,
      settingsPath: [],
    },
  ])
}
