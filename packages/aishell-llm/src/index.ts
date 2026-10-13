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
// Type-only: pulls the ctx.attachments merge. The adapter reads image request
// versions through that service, which is resolved per request rather than
// injected, so this import exists for the merge alone.
import type {} from '@deepseek-ai/dsh-attachment'
// Type-only: pulls the ctx.fs merge, so `ctx.get('fs')` below typechecks
// against the provider's real surface instead of silently widening to `any`.
import type {} from '@deepseek-ai/dsh-fs'
import { createCredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { GatewayAdapter } from './adapter.ts'

export type { GatewayAdapter, GatewayAdapterOptions } from './adapter.ts'

/** Default chat API base URL. Both `/chat/completions` and `/models` hang below `/v1`. */
const DEFAULT_BASE_URL = 'https://api.aishell.openbuildlab.com/v1'

/**
 * Default total-pixel cap one request image is scaled into, and the encoded
 * byte target the encoder aims for. Both match the pi-ai defaults, for the
 * same reason: the gateway publishes no image budget, so the route needs a
 * bound that keeps one large upload from dominating a request.
 */
const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 4_194_304
const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 1_048_576

/**
 * Default accumulated base64 bytes one request may carry before its oldest
 * images must be offloaded. Above this the request fails with
 * `IMAGE_OFFLOAD_REQUIRED` and `dsh-compaction-image-offload` (mounted by
 * `dsh-base`) replaces the oldest occurrences with placeholders. Again the
 * pi-ai default.
 */
const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20_971_520

/** Plugin config. */
export interface Config {
  /** Chat API base URL. Default: the public aishell gateway. */
  readonly baseUrl: Volatile<string>
  /** Credential store service name; empty selects the default `'aishell-dsh'`. */
  readonly keyringService: Volatile<string | undefined>
  /** Total-pixel cap one request image is projected into. */
  readonly requestImagePixelBudget: Volatile<number>
  /** Encoded-byte target for one request image. */
  readonly requestImageMaxBytes: Volatile<number>
  /** Accumulated base64 image bytes one request accepts before offload is required. */
  readonly maxRequestImageBytes: Volatile<number>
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
  requestImagePixelBudget: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET).volatile(),
  requestImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES).volatile(),
  maxRequestImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES).volatile(),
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
  /** Whether a usable AK/SK pair is stored — the fact that separates "empty catalog" from "no credentials". */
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
 * `credentialsPresent` is read from the adapter rather than assumed: without
 * credentials `listModels` answers `[]` for a reason that is not "the gateway
 * has no models", and the card's empty state is the one place a fresh user
 * learns which of the two it is.
 *
 * Returned as a plain function of the adapter so a test can pin the mapping
 * without a live context; `apply` wires it to the fetch route.
 */
export function createModelsRoute(adapter: GatewayAdapter): () => Promise<Response> {
  return () => adapter.listModels(PROVIDER).then(models => Response.json({
    credentialsPresent: adapter.hasCredentials(),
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
  // Every value below is read through a thunk, not captured: this Config is
  // entirely Volatile, so an edit is a volatile-only loader update that commits
  // into the same references and returns without re-running apply()
  // (cordis-plugin-loader/lib/index.js:381-388). The adapter instance therefore
  // outlives the values it was constructed with, and a snapshot would leave the
  // settings surface and the wire disagreeing until the next restart.
  const adapter = new GatewayAdapter({
    resolveBaseUrl: () => config.baseUrl.get(),
    keyring: store,
    // Resolved per request, not captured: `attachments` is provided by a
    // sibling plugin whose fiber may mount after this one, and
    // `dsh-attachment-local` is the ordinary provider of it.
    resolveAttachments: () => ctx.get('attachments'),
    resolveHostPath: hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
    resolveImageBudget: () => ({
      maxPixels: config.requestImagePixelBudget.get(),
      maxBytes: config.requestImageMaxBytes.get(),
    }),
    resolveMaxRequestImageBytes: () => config.maxRequestImageBytes.get(),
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
