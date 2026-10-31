/**
 * The contract between the tool handlers and the harness adapter.
 *
 * ## What this file is
 *
 * Every tool in `tools/` returns a text result — `{ content, isError? }` — and
 * takes one context object. That is the shape they are written against, and it
 * is a good one: success and failure are explicit, and every diagnostic is
 * somewhere the model reads.
 *
 * Flattening all of them into DSH's canonical-value form would be a mechanical
 * edit across every file, and a mechanical edit is where a misplaced return
 * hides until a tool runs. So the shape stays, and `bridge.ts` is the single
 * place that translates it.
 *
 * ## Why everything is declared here
 *
 * These are local types, not imports from any protocol package: this plugin has
 * no transport. `ToolRegistrar` is the one seam the tool modules depend on, and
 * it is exactly what `bridge.ts` implements — a name, a declaration, a handler.
 *
 * The declarations are deliberately the *subset* the handlers use. Anything a
 * handler needs that is not here fails to compile, which is what makes this
 * boundary trustworthy rather than merely convenient.
 *
 * @module @huaweidevtools/aishell-dsh-deploy/types
 */

/** One text block of a tool result. */
export interface TextContent {
  readonly type: 'text'
  readonly text: string
}

/** Any content block a handler may produce. */
export type ContentBlock = TextContent

/** A completed tool call, success or failure. */
export interface CallToolResult {
  readonly content: ContentBlock[]
  /** Absent means success; `true` means the text is a diagnostic. */
  readonly isError?: boolean
  readonly structuredContent?: Record<string, unknown>
}

/**
 * Per-call context handed to a handler.
 *
 * Empty. It exists so a handler that later needs the caller's session or signal
 * has one obvious place to take it from, rather than reaching into the harness
 * from a tool module.
 */
export interface ToolContext {}

/** The context type the tool modules name. */
export type ToolCtx = ToolContext

/**
 * What a tool declares when it registers.
 *
 * `annotations` is carried for the tools' own documentation; the harness has no
 * equivalent field, so `bridge.ts` does not forward it.
 */
export interface ToolRegistrationConfig {
  readonly title?: string
  readonly description?: string
  readonly annotations?: ToolAnnotations
  readonly inputSchema: unknown
}

/** Risk hints a tool may declare about itself. */
export interface ToolAnnotations {
  readonly title?: string
  readonly readOnlyHint?: boolean
  readonly destructiveHint?: boolean
  readonly idempotentHint?: boolean
  readonly openWorldHint?: boolean
}

/**
 * The registration surface the tool modules use.
 *
 * Implemented by `bridge.ts`. The handler's argument is `any` rather than
 * `unknown` because each registrar passes a handler typed to its own
 * zod-inferred shape; a stricter signature would force a cast at all 17
 * registration sites.
 */
export interface ToolRegistrar {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerTool(
    name: string,
    config: ToolRegistrationConfig,
    handler: (args: any, ctx: ToolContext) => Promise<CallToolResult>,
  ): unknown
}