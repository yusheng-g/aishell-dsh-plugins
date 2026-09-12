/**
 * TokenHub gateway LLM adapter for aishell.
 *
 * Routes model calls through the Huawei Cloud TokenHub gateway using direct
 * AK/SK signing (SDK-HMAC-SHA256). No intermediate "config fetch" or API-key
 * exchange — every request (chat + model listing) is signed with the user's
 * AK/SK credentials read from the credential store.
 *
 * @module @huaweicloud/aishell-dsh-tokenhub/adapter
 */

import {
  LlmAdapter,
  LlmError,
} from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { CredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'
import { serializeRequest } from './serialize.ts'
import { translate } from './translate.ts'
import { parseSse } from './sse.ts'
import { type SignCredentials, sign } from './signer.ts'
import type { WireModelList } from './types.ts'

/** Adapter construction options. */
export interface GatewayAdapterOptions {
  /** Chat API base URL (e.g. `https://devstation.myhuaweicloud.com/v2`). */
  readonly baseUrl: string
  /** Credential store for reading AK/SK. */
  readonly keyring: CredentialsStore
}

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

export class GatewayAdapter extends LlmAdapter {
  constructor(private readonly opts: GatewayAdapterOptions) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'AI Shell' }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    try {
      const response = await this.signedFetch('/models', 'GET', undefined, undefined)
      if (!response.ok) return []
      const json = await response.json() as WireModelList
      return (json.data ?? []).map(m => ({
        provider,
        id: m.id,
        name: m.id,
        inputModalities: ['text'],
      }))
    } catch {
      // Credentials missing or network error — return empty so the provider
      // still registers; the user can type a model ID manually.
      return []
    }
  }

  override async resolveModel(
    provider: string,
    model: string,
  ): Promise<LlmResolvedModelInfo> {
    return {
      provider,
      id: model,
      name: model,
      inputModalities: ['text'],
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
        'aishell-tokenhub: HW_ACCESS_KEY and HW_SECRET_KEY not found in credential store '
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
        ...(headers['x-sdk-security-token'] !== undefined
          ? { 'x-sdk-security-token': headers['x-sdk-security-token'] }
          : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const body = JSON.stringify(serializeRequest(options))

    let response: Response
    try {
      response = await this.signedFetch('/chat/completions', 'POST', body, options.signal)
    } catch (error: unknown) {
      if (options.signal?.aborted) throw error
      throw new LlmError(
        `aishell-tokenhub: request failed: ${error instanceof Error ? error.message : String(error)}`,
        'NETWORK_ERROR',
      )
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new LlmError(
        `aishell-tokenhub: gateway returned ${response.status}: ${text}`,
        'PROVIDER_ERROR',
        { status: response.status },
      )
    }

    if (!response.body) {
      throw new LlmError('aishell-tokenhub: gateway returned no body', 'EMPTY_RESPONSE')
    }

    yield* translate(parseSse(response.body))
  }
}
