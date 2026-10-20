/**
 * The credential-fulfilment proxy — what `auth` returns and why.
 *
 * This is the layer that had a silent-stall bug: when the credential store was
 * empty, `callTool` handed the server's `input_required` result straight back.
 * The tool layer does not treat that as an error — it validates it as a
 * success-shaped result, projects its absent `content` to an empty text, and
 * the model concludes `auth` succeeded. The next call then fails with "not
 * authenticated", the model retries `auth`, and the loop never ends.
 *
 * Nothing caught it because the branch had no test and its comment asserted
 * the opposite of what the tool layer does. These cases aim straight at it.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'

/** What the stubbed inner client returns from `callTool`, per call index. */
let replies: unknown[] = []
/** Requests the stub received. */
let calls: Array<Record<string, unknown>> = []

vi.mock('@modelcontextprotocol/client', async () => {
  const actual = await vi.importActual<typeof import('@modelcontextprotocol/client')>(
    '@modelcontextprotocol/client',
  )
  return {
    ...actual,
    // The proxy builds a Client only in the constructor; the tests call the
    // proxy factory directly, so nothing here needs to be real.
    Client: class {},
  }
})

const { withCredentialFulfilment } = await import('../src/client.ts')

/** An inner client whose `callTool` replays `replies` in order. */
function stubInner(): { callTool: (p: unknown, o?: unknown) => Promise<unknown> } {
  return {
    callTool: async (params: unknown, options: unknown) => {
      calls.push({ params, options })
      return replies.shift()
    },
  }
}

/** The `input_required` shape the server returns when it needs credentials. */
function elicitationRequest(): unknown {
  return {
    resultType: 'input_required',
    inputRequests: {
      credentials: { method: 'elicitation/create', params: { message: 'need creds' } },
    },
    _meta: {},
  }
}

beforeEach(() => {
  replies = []
  calls = []
})

describe('withCredentialFulfilment — store empty', () => {
  it('returns an error result, never a bare input_required', async () => {
    // THE regression. A bare input_required projects to an empty success.
    replies = [elicitationRequest()]
    const proxy = withCredentialFulfilment(stubInner() as never, () => undefined)

    const result = await proxy.callTool({ name: 'auth', arguments: {} })

    expect(result).toMatchObject({ isError: true })
    expect(result).not.toHaveProperty('resultType')
    expect(result).not.toHaveProperty('inputRequests')
  })

  it('states the condition in the text the model will read', async () => {
    replies = [elicitationRequest()]
    const proxy = withCredentialFulfilment(stubInner() as never, () => undefined)

    const result = await proxy.callTool({ name: 'auth', arguments: {} })
    const [firstBlock] = result.content as Array<{ text: string }>
    const text = (firstBlock as { text: string }).text

    // The model acts on this text, so it has to name the condition AND what to
    // do about it — not merely that something went wrong. The copy is bilingual
    // so the model can relay either language to the user.
    //
    // The remedy is the ACTION ("authenticate, then retry"), not the button
    // that opens the credential form: which affordance the UI shows is the
    // UI's business, and naming it here would be a second place to keep in
    // step with the shell. That is a deliberate choice, not an omission — an
    // earlier revision named the button and this one does not.
    expect(text).toContain('未进行华为云 IAM 认证')
    expect(text).toContain('请认证后重试')
    expect(text).toContain('Not authenticated with Huawei Cloud IAM')
    expect(text).toContain('authenticate, then retry')
    // And it must NOT describe how this is built. The message reaches the user
    // through the model, so anything it names is something the reader is told;
    // the previous wording explained that an MCP server wants AK/SK and that a
    // local store is empty, which is our plumbing rather than their situation.
    // Asserted rather than left to review, because "be more specific" is the
    // natural instinct when editing a message like this.
    //
    // The list is deliberately only the plumbing. `AK/SK` is Huawei's own
    // term for the user's keys and the credentials form uses it, so banning it
    // would forbid legitimate copy; and which button opens that form is a UI
    // path rather than an internal detail, so pointing at one stays allowed
    // even though this revision names none.
    for (const leak of [/MCP 服务器/, /凭据存储/, /credential store/i, /keyring/i]) {
      expect(text).not.toMatch(leak)
    }
  })

  it('does not retry the server once it knows it has nothing to answer with', async () => {
    replies = [elicitationRequest(), { content: [], isError: false }]
    const proxy = withCredentialFulfilment(stubInner() as never, () => undefined)

    await proxy.callTool({ name: 'auth', arguments: {} })

    // One call: the first attempt. A second would mean the proxy tried to
    // retry with empty responses, which the server rejects.
    expect(calls).toHaveLength(1)
  })
})

describe('withCredentialFulfilment — store populated', () => {
  it('answers the elicitation and retries once', async () => {
    replies = [elicitationRequest(), { content: [{ type: 'text', text: 'ok' }] }]
    const proxy = withCredentialFulfilment(stubInner() as never, () => ({
      ak: 'AK',
      sk: 'SK',
      region: 'cn-north-4',
    }))

    const result = await proxy.callTool({ name: 'auth', arguments: {} })

    expect(calls).toHaveLength(2)
    const retry = (calls[1] as { params: { inputResponses?: Record<string, unknown> } }).params
    expect(retry.inputResponses).toMatchObject({
      credentials: {
        action: 'accept',
        content: { ak: 'AK', sk: 'SK', region: 'cn-north-4', security_token: '' },
      },
    })
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'ok' }] })
    expect((result as { isError?: boolean }).isError).not.toBe(true)
  })

  it('carries a SecurityToken when one is stored', async () => {
    replies = [elicitationRequest(), { content: [{ type: 'text', text: 'ok' }] }]
    const proxy = withCredentialFulfilment(stubInner() as never, () => ({
      ak: 'AK',
      sk: 'SK',
      region: 'cn-north-4',
      securityToken: 'STS',
    }))

    await proxy.callTool({ name: 'auth', arguments: {} })

    const retry = (calls[1] as { params: { inputResponses?: Record<string, { content: unknown }> } }).params
    expect(retry.inputResponses?.credentials?.content).toMatchObject({ security_token: 'STS' })
  })

  it('passes an ordinary result through untouched', async () => {
    replies = [{ content: [{ type: 'text', text: 'plain' }] }]
    const proxy = withCredentialFulfilment(stubInner() as never, () => undefined)

    const result = await proxy.callTool({ name: 'openapi_request', arguments: {} })

    expect(calls).toHaveLength(1)
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'plain' }] })
  })
})
