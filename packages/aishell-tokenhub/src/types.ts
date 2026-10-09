/**
 * OpenAI-compatible chat-completions wire format (text-only).
 *
 * @module @huaweidevtools/aishell-dsh-tokenhub/types
 */

/** Request body for `POST {baseURL}/chat/completions`. */
export interface WireRequest {
  model: string
  messages: WireMessage[]
  stream: true
  stream_options: { include_usage: true }
  tools?: WireTool[]
  temperature?: number
  max_tokens?: number
  stop?: string[]
}

/** One wire message. */
export type WireMessage = WireSystemMessage | WireUserMessage | WireAssistantMessage | WireToolMessage

export interface WireSystemMessage {
  role: 'system'
  content: string
}

export interface WireUserMessage {
  role: 'user'
  content: string
}

export interface WireAssistantMessage {
  role: 'assistant'
  content?: string | null
  tool_calls?: WireAssistantToolCall[]
}

export interface WireToolMessage {
  role: 'tool'
  tool_call_id: string
  content: string
}

export interface WireAssistantToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface WireTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

/** One SSE chunk from the chat-completions stream. */
export interface WireChunk {
  choices?: WireChoice[]
  usage?: WireUsage
}

/** One model entry from the GET /models response (OpenAI-compatible). */
export interface WireModel {
  id: string
  object?: string
  owned_by?: string
  created?: number
  capabilities?: WireModelCapabilities
  modalities?: string[]
  reasoning_effort?: string[]
  limits?: WireModelLimits
  pricing?: WireModelPricing
}

export interface WireModelCapabilities {
  text?: boolean
  image?: boolean
  video?: boolean
  audio?: boolean
  streaming?: boolean
  thinking?: boolean
  tool_call?: boolean
  embedding?: boolean
}

export interface WireModelLimits {
  context_window?: number
  max_prompt_tokens?: number
  max_completion_tokens?: number
}

export interface WireModelPricing {
  currency?: string
  unit?: string
  input?: number
  cached_input?: number
  output?: number
}

/** Response body from GET /models. */
export interface WireModelList {
  data: WireModel[]
}

export interface WireChoice {
  delta?: WireDelta
  finish_reason?: string | null
}

export interface WireDelta {
  role?: string
  content?: string
  reasoning_content?: string
  tool_calls?: WireDeltaToolCall[]
}

export interface WireDeltaToolCall {
  index: number
  id?: string
  type?: 'function'
  function?: { name?: string; arguments?: string }
}

export interface WireUsage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
  completion_tokens_details?: { reasoning_tokens?: number }
}
