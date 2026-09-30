import { describe, it, expect } from 'vitest'
import type { ContentBlock, GenerateOptions, ToolCallId } from '@deepseek-ai/dsh-llm'
import { serializeRequest } from '../src/serialize.ts'

// ── fixtures ──

const text = (t: string): ContentBlock => ({ type: 'text', text: t })

const image = (): ContentBlock => ({ type: 'image', attachment: {} }) as ContentBlock

/** One tool-role message answering a tool call; the 0.1.7 message model. */
const toolResult = (callId: string, content: string) => ({
  role: 'tool',
  toolCallId: callId as ToolCallId,
  content: [text(content)],
})

const toolCall = (id: string, name: string, args: string): ContentBlock =>
  ({ type: 'tool-call', id: id as ToolCallId, name, arguments: args }) as ContentBlock

/** Build GenerateOptions from role/content pairs. serialize only reads role + content at runtime. */
function opts(
  messages: Array<{ role: 'user' | 'system' | 'assistant' | 'developer'; content: ContentBlock[] }
    | ReturnType<typeof toolResult>>,
  extra?: Record<string, unknown>,
): GenerateOptions {
  return { provider: 'aishell', model: 'glm-5.2', messages, ...extra } as unknown as GenerateOptions
}

// ── user messages ──

describe('serializeRequest — user messages', () => {
  it('serializes plain text', () => {
    const req = serializeRequest(opts([{ role: 'user', content: [text('hello')] }]))
    expect(req.messages).toEqual([{ role: 'user', content: 'hello' }])
  })

  it('concatenates multiple text blocks', () => {
    const req = serializeRequest(opts([{ role: 'user', content: [text('hello '), text('world')] }]))
    expect(req.messages).toEqual([{ role: 'user', content: 'hello world' }])
  })

  it('emits empty content when user message has no blocks', () => {
    const req = serializeRequest(opts([{ role: 'user', content: [] }]))
    expect(req.messages).toEqual([{ role: 'user', content: '' }])
  })

  it('emits empty content when user message carries only unmapped blocks', () => {
    const req = serializeRequest(opts([{ role: 'user', content: [image()] }]))
    expect(req.messages).toEqual([{ role: 'user', content: '' }])
  })
})

// ── tool-result messages ──

describe('serializeRequest — tool-result messages', () => {
  it('converts a tool-role message into a wire tool message', () => {
    const req = serializeRequest(opts([toolResult('call-1', 'sunny')]))
    expect(req.messages).toEqual([{ role: 'tool', tool_call_id: 'call-1', content: 'sunny' }])
  })

  it('keeps user text and the following tool result as separate wire messages', () => {
    const req = serializeRequest(opts([
      { role: 'user', content: [text('here: ')] },
      toolResult('call-1', 'sunny'),
    ]))
    expect(req.messages).toEqual([
      { role: 'user', content: 'here: ' },
      { role: 'tool', tool_call_id: 'call-1', content: 'sunny' },
    ])
  })
})

// ── developer messages ──

describe('serializeRequest — developer messages', () => {
  it('maps developer text onto a system-role message', () => {
    const req = serializeRequest(opts([{ role: 'developer', content: [text('use metric units')] }]))
    expect(req.messages).toEqual([{ role: 'system', content: 'use metric units' }])
  })

  it('emits no wire message for tool-change blocks without text', () => {
    const req = serializeRequest(opts([
      { role: 'developer', content: [{ type: 'tool-addition', toolName: 'search' }] as ContentBlock[] },
    ]))
    expect(req.messages).toEqual([])
  })
})

// ── system messages ──

describe('serializeRequest — system messages', () => {
  it('serializes system text', () => {
    const req = serializeRequest(opts([{ role: 'system', content: [text('be brief')] }]))
    expect(req.messages).toEqual([{ role: 'system', content: 'be brief' }])
  })
})

// ── assistant messages ──

describe('serializeRequest — assistant messages', () => {
  it('serializes plain text', () => {
    const req = serializeRequest(opts([{ role: 'assistant', content: [text('sure')] }]))
    expect(req.messages).toEqual([{ role: 'assistant', content: 'sure' }])
  })

  it('serializes tool calls with null text content', () => {
    const req = serializeRequest(opts([
      { role: 'assistant', content: [toolCall('call-1', 'get_weather', '{"city":"SF"}')] },
    ]))
    expect(req.messages).toEqual([{
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"SF"}' } }],
    }])
  })

  it('serializes text + tool calls together', () => {
    const req = serializeRequest(opts([
      { role: 'assistant', content: [text('let me check'), toolCall('call-1', 'search', '{}')] },
    ]))
    expect(req.messages).toEqual([{
      role: 'assistant',
      content: 'let me check',
      tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search', arguments: '{}' } }],
    }])
  })
})

// ── request envelope ──

describe('serializeRequest — envelope', () => {
  it('always sets stream + stream_options', () => {
    const req = serializeRequest(opts([{ role: 'user', content: [text('hi')] }]))
    expect(req.stream).toBe(true)
    expect(req.stream_options).toEqual({ include_usage: true })
  })

  it('includes tools when provided', () => {
    const req = serializeRequest(opts(
      [{ role: 'user', content: [text('hi')] }],
      { tools: [{ name: 'search', description: 'search the web', parameters: { type: 'object' } }] },
    ))
    expect(req.tools).toEqual([{
      type: 'function',
      function: { name: 'search', description: 'search the web', parameters: { type: 'object' } },
    }])
  })

  it('omits tools when empty', () => {
    const req = serializeRequest(opts([{ role: 'user', content: [text('hi')] }], { tools: [] }))
    expect(req.tools).toBeUndefined()
  })

  it('passes through optional parameters', () => {
    const req = serializeRequest(opts(
      [{ role: 'user', content: [text('hi')] }],
      { temperature: 0.7, maxTokens: 4096, stop: ['END'] },
    ))
    expect(req.temperature).toBe(0.7)
    expect(req.max_tokens).toBe(4096)
    expect(req.stop).toEqual(['END'])
  })
})
