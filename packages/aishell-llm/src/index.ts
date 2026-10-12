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
// Type-only: pulls the ctx.connection merge (the authenticated fetch registry
// the models-catalog route registers on).
import type {} from '@deepseek-ai/dsh-client-connection'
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

/** Route the Models-page card reads the live gateway catalog from. */
const MODELS_PATH = '/api/aishell/models'

/**
 * The catalog the route answers with: the gateway's `/models` entries, mapped
 * to the display shape the browser card renders, plus the credential state
 * that decides which of the two postures the card shows. Detached plain data —
 * no secret rides on it, ever (presence flags only).
 */
export interface ModelsRouteBody {
  readonly credentialsPresent: boolean
  readonly models: ReadonlyArray<{
    readonly id: string
    readonly inputModalities: readonly string[]
  }>
}

/**
 * Build the route body from the adapter's own catalog cache, so the card and
 * the pickers cannot disagree about what the gateway carries.
 *
 * Returned as a plain function of the adapter so a test can pin the mapping
 * without a live context; `apply` wires it to the fetch route.
 */
export function createModelsRoute(adapter: GatewayAdapter): () => Promise<Response> {
  return () => adapter.listModels(PROVIDER).then(models => Response.json({
    credentialsPresent: true,
    models: models.map(m => ({
      id: m.id,
      inputModalities: [...m.inputModalities ?? []],
    })),
  } satisfies ModelsRouteBody, { headers: { 'cache-control': 'no-store' } }))
}

export const name = 'aishell-llm'
export const inject = ['llm', 'connection']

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
  // The Models page's Edit card for an unknown adapter family renders the
  // host's fallback hint and nothing editable; the browser half of this plugin
  // fills the card through the `settings.models.provider-card` seat (keyed by
  // this entry's settings namespace). This route is its data source: the live
  // catalog (the same cache `listModels` serves) with a no-store cache header,
  // because the catalog follows the gateway, not the browser.
  ctx.effect(() => ctx.connection.fetch.register({
    path: MODELS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: createModelsRoute(adapter),
  }), 'aishell-llm: models catalog route')
}
