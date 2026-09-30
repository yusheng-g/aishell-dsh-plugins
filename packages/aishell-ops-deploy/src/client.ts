/**
 * MCP client with host-injected credentials.
 *
 * A thin wrapper over `@modelcontextprotocol/client` that answers the server's
 * credential elicitation request from the credential store, so the user never
 * sees a form and no secret is ever passed in the child's environment.
 *
 * ## Why this is not `dsh-mcp-client`
 *
 * The official connector builds its `Client` with `capabilities: {}` and calls
 * `callTool` without `allowInputRequired`. On a 2026-07-28 connection that
 * combination cannot carry credentials at all:
 *
 *   - The server reads the client's declared capabilities from the per-request
 *     envelope. Without `elicitation` it degrades to reading `HW_ACCESS_KEY`
 *     from the environment instead of asking.
 *   - With `autoFulfill` on (the default) the SDK looks for a registered
 *     `elicitation/create` handler, and registering one is refused outright
 *     unless the capability was declared.
 *
 * Passing credentials as environment variables is the only thing that works
 * under the official connector, and a stdio child's environment is fixed at
 * spawn — so a rotation could only take effect by killing and re-spawning the
 * server, which dropped the connection and briefly unregistered every tool.
 *
 * ## How credentials reach the server
 *
 * Every tool call goes through the proxy's `callTool`:
 *
 *   1. Call with `allowInputRequired: true`; `autoFulfill` is off, so an
 *      `input_required` answer comes back as a value rather than being
 *      auto-fulfilled (which would fail — there is no handler).
 *   2. If the result is `input_required`, fill every `elicitation/create`
 *      request from the credential store and retry with `inputResponses`
 *      plus the server's opaque `requestState`.
 *   3. Return the final result. The caller sees one ordinary tool result.
 *
 * The store is read at retry time, so a credential changed in the UI takes
 * effect on the next call with no restart anywhere.
 *
 * Tool discovery and registration are delegated to the SDK's own `syncTools`,
 * so naming, schema projection, and image handling match the official
 * connector exactly.
 *
 * @module @huaweicloud/aishell-dsh-ops-deploy/client
 */

import {
  Client,
  isInputRequiredResult,
  type CallToolResult,
  type ClientCapabilities,
  type InputResponses,
} from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

/** Credentials the elicitation form is filled with. */
export interface HostCredentials {
  readonly ak: string
  readonly sk: string
  readonly region: string
  readonly securityToken?: string
}

/** Everything the client needs to launch and run one MCP server. */
export interface CredentialClientOptions {
  /** Launch command (e.g. `'npx'`). */
  readonly command: string
  /** Launch arguments. */
  readonly args: readonly string[]
  /** Environment for the child: region and process basics, never a secret. */
  readonly env: Record<string, string>
  /** Reads current credentials, or `undefined` when none are stored. */
  readonly readCredentials: () => HostCredentials | undefined
}

/**
 * The capability set this client declares.
 *
 * `elicitation` is what makes the server *ask* rather than fall back to
 * environment variables. Declaring it does not require implementing a form —
 * the request is fulfilled programmatically (see the module doc) — so an empty
 * object is both sufficient and honest.
 */
const CLIENT_CAPABILITIES: ClientCapabilities = { elicitation: {} }

/** One embedded request inside an `input_required` result. */
interface InputRequestEntry {
  readonly method?: string
}

/**
 * Wrap a connected `Client` so credential elicitation is answered on demand.
 *
 * A `Proxy` rather than a subclass: `Client` keeps its protocol state in
 * private fields, and every method touching them must run with the instance as
 * `this`. Forwarding binds each function back to the target, so the SDK sees
 * the original object; only `callTool` is replaced.
 *
 * @param target - the live client to delegate to.
 * @param readCredentials - invoked per retry, so a rotation applies at once.
 * @returns a client-shaped object whose `callTool` fulfils `input_required`.
 */
function withCredentialFulfilment(
  target: Client,
  readCredentials: () => HostCredentials | undefined,
): Client {
  return new Proxy(target, {
    get(inner, property, receiver): unknown {
      if (property !== 'callTool') {
        const value = Reflect.get(inner, property, receiver) as unknown
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(inner)
          : value
      }

      return async (
        params: { name: string; arguments?: Record<string, unknown> },
        options: Record<string, unknown> = {},
      ): Promise<CallToolResult> => {
        // autoFulfill is off, so an input_required answer arrives as a value
        // instead of a rejection or a handler lookup.
        const first = await target.callTool(params as never, {
          ...options,
          allowInputRequired: true,
        } as never)

        if (!isInputRequiredResult(first)) return first as CallToolResult

        const credentials = readCredentials()
        const requests = (first.inputRequests ?? {}) as Record<string, InputRequestEntry>
        const inputResponses: Record<string, unknown> = {}
        if (credentials !== undefined) {
          for (const [key, entry] of Object.entries(requests)) {
            if (entry?.method !== 'elicitation/create') continue
            inputResponses[key] = {
              action: 'accept',
              content: {
                ak: credentials.ak,
                sk: credentials.sk,
                region: credentials.region,
                security_token: credentials.securityToken ?? '',
              },
            }
          }
        }

        // Nothing to answer with: hand the request back rather than guessing.
        // The tool layer turns this into a readable "credentials not
        // configured" instead of a protocol error.
        if (Object.keys(inputResponses).length === 0) {
          return first as unknown as CallToolResult
        }

        return await target.callTool(
          {
            ...params,
            inputResponses: inputResponses as InputResponses,
            ...(first.requestState === undefined ? {} : { requestState: first.requestState }),
          } as never,
          { ...options, allowInputRequired: true } as never,
        ) as CallToolResult
      }
    },
  })
}

/**
 * A connected MCP client that answers credential elicitation from the store.
 *
 * `client` carries the proxy and is what `syncTools` should receive; `connect`
 * and `close` drive the underlying connection.
 */
export class CredentialClient {
  /** Proxied client: `callTool` fulfils `input_required`, everything else is the SDK's. */
  readonly client: Client

  private readonly inner: Client
  private readonly transport: StdioClientTransport

  constructor(options: CredentialClientOptions) {
    this.inner = new Client(
      { name: 'aishell-ops-deploy', version: '0.0.1' },
      {
        capabilities: CLIENT_CAPABILITIES,
        versionNegotiation: { mode: 'auto' },
        // Manual mode: `input_required` comes back as a value we fulfil.
        // Auto-fulfilment would look for an `elicitation/create` handler, and
        // registering one both requires the declared capability and would put
        // a form in front of the user.
        inputRequired: { autoFulfill: false },
      },
    )
    this.client = withCredentialFulfilment(this.inner, options.readCredentials)
    this.transport = new StdioClientTransport({
      command: options.command,
      args: [...options.args],
      env: options.env,
    })
  }

  /** Connect to the server. Resolves once the handshake completes. */
  async connect(): Promise<void> {
    // Drive the connection through the inner instance: it owns the transport
    // and the private protocol state, none of which belongs behind the proxy.
    await this.inner.connect(this.transport)
  }

  /** The protocol revision the handshake settled on, for diagnostics. */
  negotiatedVersion(): string | undefined {
    return this.inner.getNegotiatedProtocolVersion?.()
  }

  /** Close the connection and stop the child. */
  async close(): Promise<void> {
    await this.inner.close()
  }
}
