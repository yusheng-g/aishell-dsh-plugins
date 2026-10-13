import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'

// In-memory keyring, injected below.
//
// This MUST go through `__setKeyringModule`, not `vi.mock('@napi-rs/keyring')`.
// KeyringBackend loads the native module with `createRequire(import.meta.url)`,
// which vi.mock cannot intercept — a mocked module name is simply ignored and
// the real keyring is used, so the fixtures below would be written into the
// developer's actual OS keyring and destroy their stored credentials. That is
// not hypothetical: it happened.
const { keyringStore } = vi.hoisted(() => ({ keyringStore: new Map<string, string>() }))

class MockEntry {
  constructor(private readonly service: string, private readonly account: string) {}
  private key(): string { return `${this.service}:${this.account}` }
  setPassword(value: string): void { keyringStore.set(this.key(), value) }
  getPassword(): string | null { return keyringStore.get(this.key()) ?? null }
  deletePassword(): void { keyringStore.delete(this.key()) }
}

// Mock fetch
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const { createCredentialsStore, __setKeyringModule } = await import('@huaweidevtools/aishell-dsh-credentials-store')
const { GatewayAdapter } = await import('../src/adapter.ts')

/** The adapter's instance type; the destructured class is a value, not a type. */
type GatewayAdapter = InstanceType<typeof GatewayAdapter>

// Inject before any KeyringBackend is constructed.
__setKeyringModule({ Entry: MockEntry })

const BASE_URL = 'https://test.example.com/v2'

function makeAdapter(opts?: { noCredentials?: boolean }): GatewayAdapter {
  const keyring = createCredentialsStore({ service: 'aishell-dsh' })
  if (!opts?.noCredentials) {
    keyring.set('HW_ACCESS_KEY', 'test-ak')
    keyring.set('HW_SECRET_KEY', 'test-sk')
  }
  return new GatewayAdapter({ baseUrl: BASE_URL, keyring })
}

/** Build a fake SSE ReadableStream from data payloads. */
function sseStream(payloads: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const chunks = payloads.map(p => `data: ${p}\n\n`).join('')
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(chunks))
      controller.close()
    },
  })
}

// Built through the framework's own constructor rather than a bare literal.
// Message ids are branded (`MessageId`) and a user message's source kind is
// `user`, so `{ id: 'm1', role: 'user', source: { kind: 'human' } }` is not a
// Message — and `noUncheckedIndexedAccess` plus the brand make that a compile
// error rather than something to discover at runtime.
const baseOptions: GenerateOptions = {
  provider: 'aishell',
  model: 'glm-5.2',
  messages: [
    createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello' }],
    }),
  ],
}

describe('GatewayAdapter — providerInfo / resolveModel', () => {
  it('providerInfo returns AI Shell', () => {
    const adapter = makeAdapter()
    expect(adapter.providerInfo('aishell')).toEqual({ id: 'aishell', name: 'AI Shell' })
  })

  it('resolveModel returns identity-only when /models fails', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network'))
    const adapter = makeAdapter()
    const info = await adapter.resolveModel('aishell', 'unknown-model')
    expect(info).toEqual({
      provider: 'aishell',
      id: 'unknown-model',
      name: 'unknown-model',
    })
  })

  it('resolveModel passes context window + reasoning from /models', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{
          id: 'glm-5.3-flash',
          modalities: ['text', 'image'],
          reasoning_effort: ['low', 'medium', 'high'],
          limits: { context_window: 1048576, max_completion_tokens: 131072 },
        }],
      }),
    })
    const adapter = makeAdapter()
    const info = await adapter.resolveModel('aishell', 'glm-5.3-flash')
    expect(info.id).toBe('glm-5.3-flash')
    expect(info.inputModalities).toEqual(['text', 'image'])
    expect(info.context).toEqual({ contextWindow: 1048576 })
    expect(info.defaultMaxTokens).toBe(131072)
    expect(info.reasoning?.efforts).toHaveLength(3)
    expect(info.reasoning?.efforts[0]).toEqual({ id: 'low', name: 'low' })
  })
})

describe('GatewayAdapter — listModels', () => {
  beforeEach(() => {
    keyringStore.clear()
    fetchMock.mockReset()
  })

  it('GETs /models with AK/SK signing, passes modalities', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          { id: 'glm-5.3-flash', modalities: ['text', 'image'] },
          { id: 'glm-5.2', modalities: ['text'] },
        ],
      }),
    })
    const adapter = makeAdapter()
    const models = await adapter.listModels('aishell')
    expect(models).toHaveLength(2)
    expect(models[0]).toEqual({ provider: 'aishell', id: 'glm-5.3-flash', name: 'glm-5.3-flash', inputModalities: ['text', 'image'] })
    expect(models[1]).toEqual({ provider: 'aishell', id: 'glm-5.2', name: 'glm-5.2', inputModalities: ['text'] })

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE_URL}/models`)
    expect(init.method).toBe('GET')
    // Authorization must be SDK-HMAC-SHA256, not Bearer
    expect(init.headers.Authorization).toMatch(/^SDK-HMAC-SHA256 /)
  })

  it('returns empty array on fetch error', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network'))
    const adapter = makeAdapter()
    const models = await adapter.listModels('aishell')
    expect(models).toEqual([])
  })

  it('returns empty array on non-ok response', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403 })
    const adapter = makeAdapter()
    const models = await adapter.listModels('aishell')
    expect(models).toEqual([])
  })
})

describe('GatewayAdapter — stream', () => {
  beforeEach(() => {
    keyringStore.clear()
    fetchMock.mockReset()
  })

  it('POSTs /chat/completions with AK/SK signing (not Bearer)', async () => {
    const adapter = makeAdapter()
    const ssePayloads = [
      JSON.stringify({ choices: [{ delta: { content: 'Hello' } }] }),
      JSON.stringify({ choices: [{ finish_reason: 'stop' }] }),
      '[DONE]',
    ]
    fetchMock.mockResolvedValueOnce({
      ok: true,
      body: sseStream(ssePayloads),
      text: async () => '',
    })

    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream(baseOptions)) {
      chunks.push(chunk)
    }

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE_URL}/chat/completions`)
    expect(init.method).toBe('POST')
    // Authorization must be SDK-HMAC-SHA256, not Bearer
    expect(init.headers.Authorization).toMatch(/^SDK-HMAC-SHA256 /)
    expect(init.headers.Authorization).not.toContain('Bearer')
    // x-sdk-date must be present
    expect(init.headers['x-sdk-date']).toBeTruthy()

    const types = chunks.map(c => c.type)
    expect(types[types.length - 1]).toBe('finish')
  })

  it('throws MISSING_CREDENTIAL when no AK/SK', async () => {
    const emptyKeyring = { get: () => undefined, set: () => {}, delete: () => {}, has: () => false } as unknown as CredentialsStore
    const adapter = new GatewayAdapter({ baseUrl: BASE_URL, keyring: emptyKeyring })
    await expect(adapter.stream(baseOptions)[Symbol.asyncIterator]().next()).rejects.toThrow('HW_ACCESS_KEY and HW_SECRET_KEY not found')
  })

  it('throws PROVIDER_ERROR on non-ok response', async () => {
    const adapter = makeAdapter()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, text: async () => 'forbidden' })
    await expect(adapter.stream(baseOptions)[Symbol.asyncIterator]().next()).rejects.toThrow('gateway returned 403')
  })

  it('appends the supported model list to a 4005 unsupported-model rejection', async () => {
    // The pinned default model id going stale is the failure this diagnoses:
    // the gateway drops the id, every fresh session gets 4005, and the error
    // must name what the gateway currently accepts instead.
    const adapter = makeAdapter()
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      text: async () => '{"error":{"message":"unsupported model","type":"api_error","code":"4005"}}',
    })
    // The diagnostic's catalog fetch (served from the adapter's TTL cache
    // after this one signed GET).
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [{ id: 'glm-5.3-flash' }] }),
    })
    const error = await adapter.stream(baseOptions)[Symbol.asyncIterator]().next().then(
      () => { throw new Error('expected the stream to reject') },
      (e: unknown) => e as Error,
    )
    expect(error.message).toContain('gateway returned 502')
    expect(error.message).toContain('currently supports: glm-5.3-flash')
    expect(error.message).toContain('Requested: glm-5.2')
  })

  it('keeps the plain gateway message when the catalog answers nothing', async () => {
    const adapter = makeAdapter()
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      text: async () => '{"error":{"message":"unsupported model","type":"api_error","code":"4005"}}',
    })
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403 })
    await expect(adapter.stream(baseOptions)[Symbol.asyncIterator]().next()).rejects.toThrow(
      'gateway returned 502: {"error":{"message":"unsupported model","type":"api_error","code":"4005"}}',
    )
  })
})

describe('GatewayAdapter — STS token', () => {
  beforeEach(() => {
    keyringStore.clear()
    fetchMock.mockReset()
  })

  it('includes x-security-token header when STS token is stored', async () => {
    const keyring = createCredentialsStore({ service: 'aishell-dsh' })
    keyring.set('HW_ACCESS_KEY', 'test-ak')
    keyring.set('HW_SECRET_KEY', 'test-sk')
    keyring.set('HW_SECURITY_TOKEN', 'test-sts-token')
    const adapter = new GatewayAdapter({ baseUrl: BASE_URL, keyring })

    fetchMock.mockResolvedValueOnce({
      ok: true,
      body: sseStream([JSON.stringify({ choices: [{ finish_reason: 'stop' }] }), '[DONE]']),
      text: async () => '',
    })
    for await (const _ of adapter.stream(baseOptions)) { void _ }

    const init = fetchMock.mock.calls[0]![1]
    expect(init.headers['x-security-token']).toBe('test-sts-token')
  })
})
