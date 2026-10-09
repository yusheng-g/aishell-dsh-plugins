/**
 * Serialize harness {@link GenerateOptions} into an OpenAI-compatible wire request.
 *
 * Text-only: image blocks are not mapped (the gateway adapter is for text
 * models; image support can be added later by extending `blocksToText`).
 *
 * @module @huaweidevtools/aishell-dsh-tokenhub/serialize
 */

import type { ContentBlock, GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { WireMessage, WireRequest, WireTool, WireAssistantToolCall } from './types.ts'

/** Build the POST body for `/chat/completions`. */
export function serializeRequest(options: GenerateOptions): WireRequest {
  const messages: WireMessage[] = []
  for (const message of options.messages) {
    if (message.role === 'user') {
      // A user-role message carries human text only; tool results are separate
      // tool-role messages. A message without text (e.g. image-only, which this
      // text-only adapter drops) still occupies its turn as an empty user message.
      const textBlocks = message.content.filter(block => block.type === 'text' || block.type === 'reasoning')
      messages.push({
        role: 'user',
        content: textBlocks.length > 0 ? blocksToText(textBlocks) : '',
      })
    } else if (message.role === 'tool') {
      // One tool-role message answers one assistant tool call.
      messages.push({ role: 'tool', tool_call_id: String(message.toolCallId), content: blocksToText(message.content) })
    } else if (message.role === 'developer') {
      // Developer messages carry tool-change blocks and optional text; the
      // `tools` field already reflects the active declaration set, so only the
      // text reaches the wire, as one system-role message.
      const text = blocksToText(message.content)
      if (text) {
        messages.push({ role: 'system', content: text })
      }
    } else if (message.role === 'system') {
      messages.push({ role: 'system', content: blocksToText(message.content) })
    } else {
      // assistant: separate tool-call blocks from text
      const toolCalls = message.content.filter(isToolCallBlock).map(serializeAssistantToolCall)
      const assistantText = blocksToText(message.content.filter(block => !isToolCallBlock(block)))
      messages.push({
        role: 'assistant',
        content: assistantText || null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      })
    }
  }
  return {
    model: options.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(options.tools && options.tools.length > 0
      ? { tools: options.tools.map(serializeTool) }
      : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    ...(options.stop !== undefined ? { stop: options.stop } : {}),
  }
}

/** Type guard for tool-call blocks. */
function isToolCallBlock(block: ContentBlock): block is Extract<ContentBlock, { type: 'tool-call' }> {
  return block.type === 'tool-call'
}

/** A text or reasoning block — both carry a `text` string. */
type TextLikeBlock = Extract<ContentBlock, { type: 'text' }> | Extract<ContentBlock, { type: 'reasoning' }>

function blocksToText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter(block => block.type === 'text' || block.type === 'reasoning')
    .map(block => (block as TextLikeBlock).text ?? '')
    .join('')
}

function serializeAssistantToolCall(block: Extract<ContentBlock, { type: 'tool-call' }>): WireAssistantToolCall {
  return {
    id: String(block.id),
    type: 'function',
    function: { name: block.name, arguments: block.arguments },
  }
}

function serializeTool(tool: { name: string; description: string; parameters: Record<string, unknown> }): WireTool {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }
}
