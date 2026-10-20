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
 * When the store is empty there is nothing to answer with. That case returns
 * an `isError` result naming the remedy — see the note at the return site for
 * why handing the `input_required` back instead is a silent stall rather than
 * a message.
 *
 * The store is read at retry time, so a credential changed in the UI takes
 * effect on the next call with no restart anywhere.
 *
 * Tool discovery and registration are delegated to the SDK's own `syncTools`,
 * so naming, schema projection, and image handling match the official
 * connector exactly.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/client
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
  /**
   * Invoked when the connection closes for any reason — the server process
   * exited, or `close()` was called. The supervisor uses this to notice a
   * dead server (distinguishing it from its own disposal, which is terminal)
   * so the next `acquire()` can revive instead of answering nothing.
   */
  readonly onClosed?: () => void
  /**
   * Ask the user for credentials when the store has none, and resolve with what
   * they supplied — or `undefined` if they did not supply any (declined, or the
   * request was aborted).
   *
   * `signal` is the tool call's own cancellation signal, so the prompt goes
   * away when the call does. There is deliberately no timeout here: the user
   * may be fetching a key from the console, and a form that vanishes mid-typing
   * is worse than a call that waits. Ending the turn is the way out, and the
   * signal carries that.
   *
   * `sessionId` names the conversation the form renders in; `undefined` when
   * the call has no session, in which case no form can be shown.
   *
   * Omitted when no prompt can be shown; the caller then reports the failure
   * straight away rather than stalling.
   */
  readonly requestCredentials?: (
    signal: AbortSignal | undefined,
    sessionId: string | undefined,
  ) => Promise<HostCredentials | undefined>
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
 *
 * Exported for the test that pins the empty-store branch: that branch used to
 * return a bare `input_required`, which reaches the model as a successful
 * empty result and makes it retry `auth` forever. It is a one-line behaviour
 * with a silent failure mode, so it needs a test aimed at it directly.
 */
export function withCredentialFulfilment(
  target: Client,
  readCredentials: () => HostCredentials | undefined,
  requestCredentials?: CredentialClientOptions['requestCredentials'],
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

        const requests = (first.inputRequests ?? {}) as Record<string, InputRequestEntry>

        /**
         * Fill every elicitation request from `credentials`, or return `{}` when
         * there are none to fill.
         *
         * Factored out because the store is consulted twice: once now, and once
         * after asking the user — their answer is written to the store, not
         * returned to this function, so the second read is what carries it.
         */
        const fillFrom = (credentials: HostCredentials | undefined): Record<string, unknown> => {
          const filled: Record<string, unknown> = {}
          if (credentials === undefined) return filled
          for (const [key, entry] of Object.entries(requests)) {
            if (entry?.method !== 'elicitation/create') continue
            filled[key] = {
              action: 'accept',
              content: {
                ak: credentials.ak,
                sk: credentials.sk,
                region: credentials.region,
                security_token: credentials.securityToken ?? '',
              },
            }
          }
          return filled
        }

        let inputResponses = fillFrom(readCredentials())

        // Nothing stored. If a prompt can be shown, ask; the answer is saved to
        // the credential store, so re-reading is what picks it up. Otherwise
        // fall through to the error below.
        if (Object.keys(inputResponses).length === 0 && requestCredentials !== undefined) {
          const supplied = await requestCredentials(
            options.signal as AbortSignal | undefined,
            options.credentialSessionId as string | undefined,
          )
          if (supplied !== undefined) inputResponses = fillFrom(supplied)
        }

        // Still nothing. Reporting that as a failure is the only honest option,
        // and the alternative is a silent stall.
        //
        // Handing the bare `input_required` back (what this did before) does
        // not reach the model as an error: the tool layer validates it as a
        // success-shaped CallToolResult and projects its absent `content` to an
        // empty text — so `auth` looks like it succeeded, the next call fails
        // with "not authenticated", and the model retries `auth` forever. The
        // comment that used to sit here claimed the tool layer would turn it
        // into a readable message; it does not.
        //
        // `isError: true` is what actually carries a message to the model.
        //
        // The copy is bilingual by design — this is model-facing text and the tool
        // layer has no access to the UI's locale; the model relays whichever
        // sentence matches the user's language.
        //
        // It states the user-facing CONDITION and stops: not authenticated,
        // authenticate and retry. The earlier wording went further and explained
        // how this is built ("the MCP server requires AK/SK, the local
        // credential store is empty"), which named a component the reader never
        // interacts with and a storage state they cannot see — none of which
        // changes what they should do.
        //
        // The remedy is deliberately NOT spelled out here either. Which
        // affordance opens the credential form is the UI's business, and
        // duplicating a UI path into a tool message means two places to keep in
        // step; the earlier revision named the button and this one does not, by
        // choice. "Authenticate" is what the reader has to act on.
        if (Object.keys(inputResponses).length === 0) {
          return {
            content: [{
              type: 'text',
              text:
                '未进行华为云 IAM 认证，请认证后重试。' +
                ' / Not authenticated with Huawei Cloud IAM. Please authenticate, then retry.',
            }],
            isError: true,
          } as CallToolResult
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
  /** Kept for the connect-time `onclose` hookup; replaced by `onClosed()`. */
  private options: CredentialClientOptions

  constructor(options: CredentialClientOptions) {
    this.options = options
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
    this.client = withCredentialFulfilment(
      this.inner,
      options.readCredentials,
      options.requestCredentials,
    )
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
    // `onclose` fires both for a server that died and for `close()` itself;
    // the consumer cannot tell them apart here, and does not need to —
    // either way the client is no longer usable and a new one is the remedy.
    // A plain property assignment: the SDK models `onclose` as an optional
    // property, not an event emitter. (The linter's prefer-add-event-listener
    // rule fires on this shape; it is a DOM-oriented false positive here.)
    this.inner.onclose = () => this.options.onClosed?.()
    await this.inner.connect(this.transport)
  }

  /** The protocol revision the handshake settled on, for diagnostics. */
  negotiatedVersion(): string | undefined {
    return this.inner.getNegotiatedProtocolVersion?.()
  }

  /**
   * Register the connection-closed notification after construction.
   *
   * The supervisor needs it before `connect()` resolves (a server that dies
   * during the handshake must already be observable), but it builds the client
   * through a factory that connects on its own schedule — so this setter
   * completes the lifecycle alongside `connect`/`close`.
   *
   * @param notify - invoked once when the connection closes for any reason.
   */
  onClosed(notify: () => void): void {
    this.options = { ...this.options, onClosed: notify }
    this.inner.onclose = notify
  }

  /** Close the connection and stop the child. */
  async close(): Promise<void> {
    await this.inner.close()
  }
}
