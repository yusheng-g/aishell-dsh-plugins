/**
 * MCP tool bridge: discovery, naming, and registration on the harness tool
 * registry.
 *
 * Reproduces `@deepseek-ai/dsh-mcp-client`'s `syncTools` and `publicToolName`,
 * which the package declares in its types but does not export from its entry
 * point. Keeping the rules identical matters: the model-facing names must match
 * what the official connector would produce for the same server, or history and
 * prompts that mention a tool by name would stop resolving.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/tools
 */

import { createHash } from 'node:crypto'
import type { Client } from '@modelcontextprotocol/client'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import type { Context } from '@deepseek-ai/cordis'

/** Maximum length of a model-facing tool name (DeepSeek function-name contract). */
const MAX_PUBLIC_NAME_LENGTH = 64
/** Characters the function-name contract does not accept. */
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g
/** Hex characters of the identity hash appended when normalization changes the name. */
const HASH_LENGTH = 12

/** Live registrations owned by one server, keyed by model-facing name. */
export type ToolDisposers = Map<string, () => void>

/** Options for one synchronization. */
export interface ToolBridgeOptions {
  /** Namespace the server's tools register under. */
  readonly serverName: string
  /** Whether a registry conflict rejects (initial sync) or is contained (re-sync). */
  readonly registrationFailure: 'contain' | 'throw'
  /** Per-call timeout handed to each tool definition. */
  readonly toolCallTimeoutMs: number
}

/**
 * Derive the model-facing name for one MCP tool.
 *
 * The clean case is `mcp__<serverName>__<rawName>` verbatim. When character
 * replacement or truncation to the function-name contract changes the name, a
 * 12-hex-char SHA-256 of the identity is appended so two distinct MCP
 * identities can never collapse into the same public name.
 *
 * @param serverName - the server's namespace.
 * @param rawName - the server's own tool name.
 * @returns the globally unique, model-facing tool name.
 */
export function publicToolName(serverName: string, rawName: string): string {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(INVALID_NAME_CHARS, '_')
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) return normalized
  const hash = createHash('sha256').update(`${serverName}\0${rawName}`).digest('hex').slice(0, HASH_LENGTH)
  return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`
}

/**
 * Sync the server's tool list into the harness tool registry.
 *
 * Two phases keep the swap safe: the next generation is built completely before
 * anything is disposed, so a failed `tools/list` leaves the previous generation
 * registered; only then are the old registrations disposed and the new ones
 * added. A conflict during the swap can only mean a foreign registration sits
 * on this server's namespace, in which case the partial generation is rolled
 * back — better zero tools from this server than a half-registered set.
 *
 * @param client - connected client used to list tools.
 * @param ctx - context providing the `tools` registry.
 * @param options - namespace, failure policy, and per-call timeout.
 * @param previous - disposers from the prior synchronization.
 * @returns the live registrations, keyed by model-facing name.
 */
export async function syncTools(
  client: Client,
  ctx: Context,
  options: ToolBridgeOptions,
  previous: ToolDisposers,
): Promise<ToolDisposers> {
  const definitions = new Map<string, ReturnType<typeof createMcpToolDefinition>>()

  const listed = client.getServerCapabilities()?.tools === undefined
    ? { tools: [] }
    : await client.listTools(undefined, { cacheMode: 'refresh' })

  for (const tool of listed.tools) {
    const name = publicToolName(options.serverName, tool.name)
    if (definitions.has(name)) {
      throw new Error(
        `aishell-ops-deploy(${options.serverName}): server listed tool "${tool.name}" more than once — invalid tool list`,
      )
    }
    definitions.set(name, createMcpToolDefinition(ctx, {
      name,
      rawName: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
      ...(tool.execution?.taskSupport === 'required' ? { taskRequired: true } : {}),
      call: (args, execution) => client.callTool(
        { name: tool.name, arguments: args },
        {
          signal: execution.signal,
          // The conversation the credential form (if any) renders in. Carried
          // per call because it comes from the caller's Agent, which only the
          // execution context knows — the proxy itself never sees an Agent.
          // The proxy reads it off `options` by name; the SDK ignores keys it
          // does not know.
          credentialSessionId: execution.agent?.session.id,
          timeout: options.toolCallTimeoutMs,
          toolDefinition: tool,
        } as never,
      ),
    }))
  }

  for (const dispose of previous.values()) dispose()

  const disposers: ToolDisposers = new Map()
  try {
    for (const [name, definition] of definitions) {
      disposers.set(name, ctx.tools.register(definition))
    }
  } catch (error) {
    // Roll back: a partially registered generation would leave the model with
    // some of this server's tools and no way to tell which.
    for (const dispose of disposers.values()) dispose()
    ctx.logger.error(
      `aishell-ops-deploy(${options.serverName}): tool registration failed, no tools registered: ${String(error)}`,
    )
    if (options.registrationFailure === 'throw') throw error
    return new Map()
  }
  return disposers
}
