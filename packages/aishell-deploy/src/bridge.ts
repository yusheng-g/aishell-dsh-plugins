/**
 * The seam between the tool handlers and DSH's tool registry.
 *
 * ## What this module is
 *
 * The tool modules in `tools/` register themselves through `registerTool(name,
 * declaration, handler)` and return `{ content, isError? }`. This module plays
 * that registrar's role — collecting the declarations — and converts each one
 * into a DSH `ToolDefinition`.
 *
 * ## Why the handlers are not rewritten
 *
 * Their result shape is a good internal contract: success and failure are
 * explicit, and every diagnostic is somewhere the model reads. Flattening 5000
 * lines of handlers into canonical values would be a mechanical diff across
 * every file, and a mechanical diff is where a misplaced return hides until a
 * tool runs. So the handlers stay, and this module is the only place that knows
 * both vocabularies.
 *
 * ## What DSH needs that the handlers did not produce
 *
 *   - **A canonical output value.** DSH tools return a lossless-JSON value and
 *     render it. That value is the result itself, so `structuredContent`
 *     survives for programmatic callers and `render` alone decides what the
 *     model reads.
 *   - **A failure that is really a failure.** `isError` becomes a rejection:
 *     DSH records rejection as a failed call, and an error payload returned as
 *     a value reads to the model as success.
 *   - **JSON Schema, not a zod object.** `parameters` is a JSON Schema, and the
 *     tools declare zod. The conversion happens once, at registration.
 *
 * @module @huaweidevtools/aishell-dsh-deploy/bridge
 */

import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ContentBlock as DshContentBlock } from '@deepseek-ai/dsh-llm'

import type {
  CallToolResult,
  ContentBlock,
  ToolContext,
  ToolRegistrar,
  ToolRegistrationConfig,
} from './types.ts'

/** One captured registration. */
interface CapturedTool {
  readonly name: string
  readonly config: ToolRegistrationConfig
  readonly handler: (args: unknown, ctx: ToolContext) => Promise<CallToolResult>
}

/**
 * Collect the tools the `register*()` functions register.
 *
 * @returns the registrar the tool modules write into, and the list it fills.
 */
export function createRegistrar(): {
  readonly registrar: ToolRegistrar
  readonly captured: CapturedTool[]
} {
  const captured: CapturedTool[] = []
  const registrar: ToolRegistrar = {
    registerTool(
      name: string,
      config: ToolRegistrationConfig,
      handler: (args: never, ctx: ToolContext) => Promise<CallToolResult>,
    ): void {
      captured.push({ name, config, handler: handler as CapturedTool['handler'] })
    },
  }
  return { registrar, captured }
}

/**
 * The model-facing name for one tool.
 *
 * Registered as `aishell__<name>`. The prefix exists because this plugin is not
 * the only source of cloud tools in a deployment, and a bare `terraform_apply`
 * in a shared namespace is one collision away from calling someone else's tool.
 *
 * @param rawName - the tool's own name.
 */
export function publicToolName(rawName: string): string {
  return `aishell__${rawName}`
}

/**
 * Convert one registration into a DSH tool definition.
 *
 * @param tool - the captured registration.
 * @param timeoutMs - per-call budget handed to the harness.
 * @returns the definition to hand to `ctx.tools.register`.
 */
export function toToolDefinition(
  tool: CapturedTool,
  timeoutMs: number,
): ToolDefinition {
  const name = publicToolName(tool.name)
  const description = tool.config.description ?? ''
  const parameters = toJsonSchema(tool.config.inputSchema, tool.name)

  return {
    name,
    description,
    parameters,
    output: {
      schema: { type: 'object' },
      render: (_args, value) => renderResult(value as unknown as CallToolResult),
    },
    timeoutMs,
    async execute(args, exec) {
      const result = await tool.handler(args, contextFor(exec))
      return unwrapOrThrow(result)
    },
  }
}

/**
 * The handler context for one execution.
 *
 * Empty today: nothing the tool modules read lives on the harness context.
 * It stays a function so the next handler that needs the caller's session or
 * signal has one obvious place to take it from, rather than reaching into the
 * harness from a tool module.
 *
 * @param _exec - the harness execution context.
 * @returns the handler context.
 */
function contextFor(_exec: unknown): ToolContext {
  return {}
}

/**
 * Turn a handler's return into the canonical value, or throw on failure.
 *
 * @param result - what the handler returned.
 * @returns the canonical value (the result itself).
 * @throws when the handler reported an error, with the diagnostic as the message.
 */
function unwrapOrThrow(result: CallToolResult): CallToolResult {
  if (result.isError === true) throw new Error(textOf(result.content))
  return result
}

/**
 * Project a canonical value into the blocks the model reads.
 *
 * DSH's content vocabulary is text/reasoning/image-with-attachment; these
 * handlers only ever produce text. Dropping an unexpected block would render a
 * successful call as empty, which reads like a broken tool — so anything that
 * is not text is reported instead of silently discarded.
 *
 * @param value - the tool result.
 * @returns its content blocks.
 */
function renderResult(value: CallToolResult): DshContentBlock[] {
  const blocks: DshContentBlock[] = []
  for (const block of value.content) {
    if (block.type === 'text') blocks.push({ type: 'text', text: block.text })
    else {
      blocks.push({
        type: 'text',
        text: '[content unavailable: this tool produced a block type this deployment cannot '
          + 'render]',
      })
    }
  }
  return blocks.length === 0 ? [{ type: 'text', text: '(no output)' }] : blocks
}

/** Concatenate a result's text blocks, for use as an error message. */
function textOf(content: readonly ContentBlock[]): string {
  const text = content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  return text === '' ? 'the tool reported an error without a message' : text
}

/**
 * Convert a tool's declared `inputSchema` into JSON Schema.
 *
 * The tools declare zod objects. `z.toJSONSchema` is exact for every shape they
 * use (objects, arrays, enums, optional fields, `describe`) and drops only the
 * runtime refinements — `superRefine` cannot be expressed in JSON Schema at all.
 * That is not a gap: the handlers re-run their own `safeParse` where the
 * refinement matters, which is why every one of them still parses its
 * arguments itself.
 *
 * @param schema - whatever the tool declared.
 * @param toolName - for the failure message.
 * @returns a JSON Schema object DSH can hand the model.
 */
function toJsonSchema(schema: unknown, toolName: string): Record<string, unknown> {
  if (!isZodType(schema)) {
    throw new Error(
      `aishell-deploy: tool "${toolName}" declared an input schema that is not a zod type`,
    )
  }
  const json = z.toJSONSchema(schema, {
    // `io: 'input'` describes what the caller may send, which is what a tool's
    // parameters are. Without it, defaults and transforms leak the output shape.
    io: 'input',
    // DSH does not dereference external `$ref`s; inline everything.
    reused: 'inline',
  }) as Record<string, unknown>
  // `$schema` is metadata for validators; the registry does not want it.
  delete json.$schema
  return json
}

/**
 * Whether a value is a zod type.
 *
 * Structural rather than `instanceof`: there is exactly one zod copy in this
 * package's tree, but a structural check keeps this module independent of that
 * fact — and `instanceof` across two copies fails in the least legible way. The
 * `_zod` brand is what zod 4 puts on every schema.
 */
function isZodType(value: unknown): value is z.ZodType {
  return typeof value === 'object'
    && value !== null
    && '_zod' in value
    && (value as { _zod?: { def?: unknown } })._zod?.def !== undefined
}