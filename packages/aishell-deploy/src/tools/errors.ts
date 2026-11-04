import type { CallToolResult, TextContent, ToolContext } from "../types.js";

import { denyTool } from "../permission/gate.js";

/**
 * Tool handler context — the harness adapter's, re-exported here because every
 * tool module already imports it from this file.
 *
 * Empty today; see `../types.ts` for why it is kept.
 */
export type ToolCtx = ToolContext;

/** What a tool handler may return. */
export type ToolResult = CallToolResult;

/**
 * A successful tool result: text content (and optional structured content).
 *
 * Tools return `content` arrays. `isError` is omitted
 * (defaults to false) on success.
 */
export function ok(text: string, structured?: Record<string, unknown>): CallToolResult {
  const content: TextContent[] = [{ type: "text", text }];
  if (structured !== undefined) {
    return { content, structuredContent: structured };
  }
  return { content };
}

/**
 * A failed tool result: `isError: true` + text content.
 *
 * All tool failures return this shape. The model
 * checks `isError`, reads `content[0].text` for the diagnostic.
 */
export function fail(message: string): CallToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

/**
 * Wrap an async tool handler so thrown errors become `fail()` results
 * instead of propagating as JSON-RPC internal errors.
 *
 * Tool handlers throw for unexpected failures (network, filesystem, bugs).
 * The message belongs in `content[0].text`, where the model reads and acts on
 * it — a thrown stack trace that never reaches the result tells the model
 * nothing it can use.
 *
 * The read-only gate runs first, before the handler body: a refused call must
 * not reach any part of its implementation, including argument validation that
 * might touch the filesystem. A tool declared in `CLOUD_MUTATING_TOOLS` is
 * refused here in read-only mode and never starts.
 */
export function guard<TArgs extends Record<string, unknown> | undefined>(
  fn: (args: TArgs, ctx: ToolCtx) => Promise<ToolResult>,
  toolName?: string,
): (args: TArgs, ctx: ToolCtx) => Promise<ToolResult> {
  return async (args, ctx) => {
    if (toolName !== undefined) {
      const refusal = denyTool(toolName);
      if (refusal !== undefined) return fail(refusal);
    }
    try {
      return await fn(args, ctx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return fail(msg);
    }
  };
}
