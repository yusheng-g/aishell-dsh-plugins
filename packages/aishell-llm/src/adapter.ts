/**
 * aishell LLM gateway adapter for DSH.
 *
 * Routes model calls through the aishell gateway using direct
 * AK/SK signing (SDK-HMAC-SHA256). No intermediate "config fetch" or API-key
 * exchange — every request (chat + model listing) is signed with the user's
 * AK/SK credentials read from the credential store.
 *
 * @module @huaweidevtools/aishell-dsh-llm/adapter
 */

import {
  LlmAdapter,
  LlmError,
} from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmReasoningEffortInfo,
  LlmResolvedModelInfo,
  ModelModality,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { CredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { serializeRequest } from './serialize.ts'
import { translate } from './translate.ts'
import { parseSse } from './sse.ts'
import { type SignCredentials, sign } from '@huaweidevtools/aishell-dsh-credentials-store/signer'
import type { WireModel, WireModelList } from './types.ts'

/** Adapter construction options. */
export interface GatewayAdapterOptions {
  /** Chat API base URL (e.g. `https://api.aishell.openbuildlab.com`). */
  readonly baseUrl: string
  /** Credential store for reading AK/SK. */
  readonly keyring: CredentialsStore
}

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

/**
 * Map the gateway's `modalities` array (e.g. `["text","image"]`) to DSH's
 * `ModelModality` vocabulary. DSH currently defines only `'text' | 'image'`;
 * other modalities (audio, video) are dropped — the gateway still accepts
 * them, but the harness catalog cannot advertise them.
 */
function mapModalities(modalities: readonly string[] | undefined): { inputModalities: readonly ModelModality[] } | Record<string, never> {
  if (modalities === undefined || modalities.length === 0) return {}
  const mapped = modalities.filter((m): m is ModelModality => m === 'text' || m === 'image')
  return mapped.length > 0 ? { inputModalities: mapped } : {}
}

export class GatewayAdapter extends LlmAdapter {
  /** Cached /models response (TTL-bounded so credential changes eventually refresh). */
  private modelsCache: { promise: Promise<readonly WireModel[]>; expires: number } | undefined
  private static readonly MODELS_TTL_MS = 60_000

  constructor(private readonly opts: GatewayAdapterOptions) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'AI Shell' }
  }

  /**
   * Fetch the raw wire models from `/models`, cached for a short TTL so
   * `listModels` and `resolveModel` don't each sign a separate request.
   * Returns `[]` on any failure (missing credentials, network, non-ok) so
   * the provider still registers — the user can type a model ID manually.
   */
  private async fetchWireModels(): Promise<readonly WireModel[]> {
    const now = Date.now()
    if (this.modelsCache !== undefined && this.modelsCache.expires > now) {
      return this.modelsCache.promise
    }
    // No credentials yet — return empty WITHOUT caching, so the next call
    // (after the user saves credentials) re-fetches instead of reading a
    // cached empty list for the full TTL.
    const creds = this.readCredentials()
    if (!creds?.ak) return []
    const promise = (async () => {
      const response = await this.signedFetch('/models', 'GET', undefined, undefined)
      if (!response.ok) return []
      const json = await response.json() as WireModelList
      return json.data ?? []
    })().catch(() => [] as readonly WireModel[])
    this.modelsCache = { promise, expires: now + GatewayAdapter.MODELS_TTL_MS }
    return promise
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const wireModels = await this.fetchWireModels()
    return wireModels.map(m => ({
      provider,
      id: m.id,
      name: m.id,
      ...mapModalities(m.modalities),
    }))
  }

  override async resolveModel(
    provider: string,
    model: string,
  ): Promise<LlmResolvedModelInfo> {
    const wireModels = await this.fetchWireModels()
    const wire = wireModels.find(m => m.id === model)
    const base = {
      provider,
      id: model,
      name: model,
      ...mapModalities(wire?.modalities),
    }
    if (wire === undefined) return base

    const contextWindow = wire.limits?.context_window
    const maxCompletion = wire.limits?.max_completion_tokens
    const efforts = wire.reasoning_effort

    return {
      ...base,
      ...(typeof contextWindow === 'number' && contextWindow > 0
        ? { context: { contextWindow } }
        : {}),
      ...(typeof maxCompletion === 'number' && maxCompletion > 0
        ? { defaultMaxTokens: maxCompletion }
        : {}),
      ...(Array.isArray(efforts) && efforts.length > 0
        ? { reasoning: { efforts: efforts.map(e => ({ id: e, name: e }) as LlmReasoningEffortInfo) } }
        : {}),
    }
  }

  /** Read AK/SK (and optional SecurityToken) from the credential store. */
  private readCredentials(): SignCredentials | undefined {
    const ak = this.opts.keyring.get(AK_ACCOUNT)
    const sk = this.opts.keyring.get(SK_ACCOUNT)
    if (!ak || !sk) return undefined
    const securityToken = this.opts.keyring.get(TOKEN_ACCOUNT)
    return { ak, sk, ...(securityToken ? { securityToken } : {}) }
  }

  /** Read credentials or throw MISSING_CREDENTIAL — every signing code path goes through here. */
  private requireCredentials(): SignCredentials {
    const creds = this.readCredentials()
    if (!creds) {
      throw new LlmError(
        'aishell-llm: HW_ACCESS_KEY and HW_SECRET_KEY not found in credential store '
        + '(service "aishell-dsh"); store them first',
        'MISSING_CREDENTIAL',
      )
    }
    return creds
  }

  /**
   * Sign a request with AK/SK and fetch. Encapsulates the SDK-HMAC-SHA256
   * signing flow: read credentials → sign → attach headers → fetch.
   */
  private async signedFetch(
    path: string,
    method: 'GET' | 'POST',
    body: string | undefined,
    signal?: AbortSignal,
  ): Promise<Response> {
    const creds = this.requireCredentials()
    const url = new URL(this.opts.baseUrl)
    const headers = sign(method, url.host, path, {}, body ?? '', creds)
    return fetch(`${this.opts.baseUrl}${path}`, {
      method,
      headers: {
        host: headers.host,
        'x-sdk-date': headers['x-sdk-date'],
        Authorization: headers.Authorization,
        ...(headers['x-security-token'] !== undefined
          ? { 'x-security-token': headers['x-security-token'] }
          : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    })
  }

  /**
   * Diagnose an "unsupported model" rejection and append what to do about it.
   *
   * The gateway answers a model id it does not carry with code 4005. The
   * default selection is a pinned literal (it must be readable before any
   * credential or network call could enumerate the catalog), so the day the
   * catalog drops that id, every fresh session fails here. Rather than leave
   * the user to reverse-engineer the supported set, the failure itself asks
   * the gateway (the catalog cache usually makes this a second signed GET
   * already in flight) and names the models it currently accepts.
   *
   * Returns '' for any other failure, so the message stays untouched there.
   */
  private async unsupportedModelHint(status: number, text: string, options: GenerateOptions): Promise<string> {
    if (status !== 502 || !text.includes('"code":"4005"')) return ''
    const ids = (await this.fetchWireModels().catch(() => []) as readonly WireModel[])
      .map(m => m.id)
      .filter(id => id.length > 0)
    if (ids.length === 0) return ''
    return ` (this gateway currently supports: ${ids.join(', ')}; switch the model in the picker`
      + ` — the switch also becomes your saved default. Requested: ${options.model})`
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const body = JSON.stringify(serializeRequest(options))

    let response: Response
    try {
      response = await this.signedFetch('/chat/completions', 'POST', body, options.signal)
    } catch (error: unknown) {
      if (options.signal?.aborted) throw error
      throw new LlmError(
        `aishell-llm: request failed: ${error instanceof Error ? error.message : String(error)}`,
        'NETWORK_ERROR',
      )
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new LlmError(
        `aishell-llm: gateway returned ${response.status}: ${text}`
        + await this.unsupportedModelHint(response.status, text, options),
        'PROVIDER_ERROR',
        { status: response.status },
      )
    }

    if (!response.body) {
      throw new LlmError('aishell-llm: gateway returned no body', 'EMPTY_RESPONSE')
    }

    yield* translate(parseSse(response.body))
  }
}
