/**
 * Serialize harness {@link GenerateOptions} into an OpenAI-compatible wire request.
 *
 * Text-only: image blocks are not mapped (the gateway adapter is for text
 * models; image support can be added later by extending `blocksToText`).
 *
 * @module @huaweicloud/aishell-dsh-tokenhub/serialize
 */

import type { ContentBlock, GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { WireMessage, WireRequest, WireTool, WireAssistantToolCall } from './types.ts'

/** Build the POST body for `/chat/completions`. */
export function serializeRequest(options: GenerateOptions): WireRequest {
  const messages: WireMessage[] = []
  for (const message of options.messages) {
    if (message.role === 'user') {
      // A harness user-role message may carry human text, tool-result blocks,
      // or both. Tool-result blocks become OpenAI `tool`-role messages; plain
      // text/reasoning stays in one `user`-role message.
      const toolResults = message.content.filter(isToolResultBlock)
      const textBlocks = message.content.filter(block => block.type === 'text' || block.type === 'reasoning')
      if (textBlocks.length > 0) {
        messages.push({ role: 'user', content: blocksToText(textBlocks) })
      }
      for (const tr of toolResults) {
        messages.push({ role: 'tool', tool_call_id: String(tr.toolCallId), content: blocksToText(tr.content) })
      }
      if (textBlocks.length === 0 && toolResults.length === 0) {
        messages.push({ role: 'user', content: '' })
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

/** Type guard for tool-result blocks. */
function isToolResultBlock(block: ContentBlock): block is Extract<ContentBlock, { type: 'tool-result' }> {
  return block.type === 'tool-result'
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
