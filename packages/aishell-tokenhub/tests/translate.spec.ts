import { describe, it, expect } from 'vitest'
import { translate } from '../src/translate.ts'

/** Build an async iterable of SSE data payloads (what parseSse yields). */
async function* payloads(data: string[]): AsyncGenerator<string> {
  for (const d of data) yield d
}

describe('translate — text streaming', () => {
  it('emits block-start, text-deltas, block-end, finish', async () => {
    const chunks: string[] = [
      JSON.stringify({ choices: [{ delta: { content: 'Hello' } }] }),
      JSON.stringify({ choices: [{ delta: { content: ' world' } }] }),
      JSON.stringify({ choices: [{ finish_reason: 'stop' }] }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)

    const types = out.map(c => c.type)
    expect(types[0]).toBe('block-start')
    expect(types[1]).toBe('text-delta')
    expect(types[2]).toBe('text-delta')
    expect(types[out.length - 1]).toBe('finish')
    expect(out[out.length - 1].reason).toEqual({ kind: 'stop' })

    const textDelta = out.find(c => c.type === 'text-delta' && c.text === 'Hello')
    expect(textDelta).toBeDefined()
  })
})

describe('translate — reasoning streaming', () => {
  it('emits reasoning-delta for reasoning_content', async () => {
    const chunks: string[] = [
      JSON.stringify({ choices: [{ delta: { reasoning_content: 'Thinking...' } }] }),
      JSON.stringify({ choices: [{ finish_reason: 'stop' }] }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)

    expect(out.some(c => c.type === 'reasoning-delta' && c.text === 'Thinking...')).toBe(true)
    // reasoning block must be closed before finish
    const blockEndIdx = out.findIndex(c => c.type === 'block-end')
    const finishIdx = out.findIndex(c => c.type === 'finish')
    expect(blockEndIdx).toBeLessThan(finishIdx)
  })
})

describe('translate — tool calls', () => {
  it('accumulates tool-call arguments across deltas', async () => {
    const chunks: string[] = [
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"ci' } }] } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Beijing"}' } }] } }] }),
      JSON.stringify({ choices: [{ finish_reason: 'tool_calls' }] }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)

    const blockEnd = out.find(c => c.type === 'block-end')
    expect(blockEnd).toBeDefined()
    expect(blockEnd.block.type).toBe('tool-call')
    expect(blockEnd.block.name).toBe('get_weather')
    expect(blockEnd.block.arguments).toBe('{"city":"Beijing"}')

    const finish = out.find(c => c.type === 'finish')
    expect(finish.reason).toEqual({ kind: 'tool-calls' })
  })
})

describe('translate — usage + finish', () => {
  it('maps usage fields including reasoning tokens', async () => {
    const chunks: string[] = [
      JSON.stringify({ choices: [{ finish_reason: 'stop' }] }),
      JSON.stringify({ usage: { prompt_tokens: 17, completion_tokens: 954, total_tokens: 971, completion_tokens_details: { reasoning_tokens: 922 } } }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)

    const usage = out.find(c => c.type === 'usage')
    expect(usage).toBeDefined()
    expect(usage.usage.inputTokens).toBe(17)
    expect(usage.usage.outputTokens).toBe(954)
    expect(usage.usage.reasoningTokens).toBe(922)
    expect(usage.usage.totalTokens).toBe(971)

    // usage must come before finish
    const usageIdx = out.findIndex(c => c.type === 'usage')
    const finishIdx = out.findIndex(c => c.type === 'finish')
    expect(usageIdx).toBeLessThan(finishIdx)
  })
})

describe('translate — finish reasons', () => {
  it('maps length → max-tokens', async () => {
    const chunks: string[] = [
      JSON.stringify({ choices: [{ finish_reason: 'length' }] }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)
    expect(out[out.length - 1].reason).toEqual({ kind: 'max-tokens' })
  })

  it('defaults to stop when no finish_reason', async () => {
    const chunks: string[] = ['[DONE]']
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)
    expect(out[out.length - 1].reason).toEqual({ kind: 'stop' })
  })
})

describe('translate — edge cases', () => {
  it('skips malformed JSON chunks', async () => {
    const chunks: string[] = [
      'not json',
      JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }),
      JSON.stringify({ choices: [{ finish_reason: 'stop' }] }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)
    expect(out.some(c => c.type === 'text-delta' && c.text === 'ok')).toBe(true)
  })

  it('handles interleaved text + reasoning blocks', async () => {
    const chunks: string[] = [
      JSON.stringify({ choices: [{ delta: { reasoning_content: 'think' } }] }),
      JSON.stringify({ choices: [{ delta: { content: 'answer' } }] }),
      JSON.stringify({ choices: [{ finish_reason: 'stop' }] }),
      '[DONE]',
    ]
    const out = []
    for await (const c of translate(payloads(chunks))) out.push(c)

    // Both blocks must be opened and closed
    const blockStarts = out.filter(c => c.type === 'block-start')
    const blockEnds = out.filter(c => c.type === 'block-end')
    expect(blockStarts).toHaveLength(2)
    expect(blockEnds).toHaveLength(2)
    // Blocks closed in index order
    expect(blockEnds[0].index).toBeLessThanOrEqual(blockEnds[1].index)
  })
})
