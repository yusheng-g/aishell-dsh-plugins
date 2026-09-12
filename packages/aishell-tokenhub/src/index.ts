/**
 * aishell TokenHub gateway adapter plugin.
 *
 * Registers the `aishell` provider route on `ctx.llm`, routing model calls
 * through the TokenHub gateway. Every request is signed directly with the
 * user's AK/SK (SDK-HMAC-SHA256) — no intermediate API-key exchange. AK/SK
 * are read from the credential store (OS keyring with memory fallback) via
 * `createCredentialsStore`.
 *
 * Credential management (settings namespace + watch → store transfer) lives
 * in `aishell-credentials`; this plugin only consumes the stored credentials.
 *
 * @module @huaweicloud/aishell-dsh-tokenhub
 */

import type { Context } from '@deepseek-ai/cordis'
import { createCredentialsStore } from '@huaweicloud/aishell-dsh-credentials-store'
import { GatewayAdapter } from './adapter.ts'

export type { GatewayAdapter, GatewayAdapterOptions } from './adapter.ts'

/** Plugin config. */
export interface Config {
  /** Chat API base URL. Default: the public devstation gateway. */
  readonly baseUrl?: string
  /** Credential store service name; defaults to `'aishell-dsh'`. */
  readonly keyringService?: string
}

/** Default chat API base URL. */
const DEFAULT_BASE_URL = 'https://devstation.myhuaweicloud.com/v2'

export const name = 'aishell-tokenhub'
export const inject = ['llm']

/** The provider route this plugin owns. */
export const PROVIDER = 'aishell'

export function apply(ctx: Context, config: Config = {}): void {
  const store = createCredentialsStore(
    config.keyringService ? { service: config.keyringService } : {},
  )
  const adapter = new GatewayAdapter({
    baseUrl: config.baseUrl ?? DEFAULT_BASE_URL,
    keyring: store,
  })
  ctx.llm.registerAdapter([PROVIDER], adapter)
}
