/**
 * The credential prompter — asking the person, and every way the wait ends.
 *
 * The failure modes here are all silent: a prompt that is never settled leaves
 * a tool call hanging, a superseded prompt that keeps its resolver answers the
 * wrong call, and an aborted prompt that stays up shows a form for a turn that
 * is over. None of them throw, so each one needs a case.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'

/**
 * The most recent emitted request. The tests always assert a length first, and
 * `noUncheckedIndexedAccess` cannot see that, so the presence check lives here
 * once instead of as `?.` on every later property read.
 */
function requestAt(index: number) {
  const [entry] = emitted.slice(index, index + 1) as [typeof emitted[number]]
  expect(entry).toBeDefined()
  return entry
}

function latestRequest() {
  return requestAt(emitted.length - 1)
}

/** Emitted `aishell/credential-request` payloads. */
let emitted: Array<{
  settle: (c: unknown) => void
  signal: AbortSignal | undefined
  sessionId: string | undefined
}> = []

const ctx = {
  emit: (event: string, payload: unknown) => {
    if (event !== 'aishell/credential-request') throw new Error(`unexpected event ${event}`)
    emitted.push(payload as never)
  },
} as unknown as Context

const { createCredentialPrompter } = await import('../src/credential-prompt.ts')

beforeEach(() => { emitted = [] })

describe('createCredentialPrompter — the ask', () => {
  it('emits a request carrying the session it renders in', () => {
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    void prompter.request(undefined, 'sess-1')

    expect(emitted).toHaveLength(1)
    expect(latestRequest().sessionId).toBe('sess-1')
  })

  it('resolves with the region added, since the form does not collect one', async () => {
    // The credential store has no region; the server needs one with every
    // credential. The prompter is where the two meet.
    const prompter = createCredentialPrompter(ctx, 'ap-southeast-3')
    const answer = prompter.request(undefined, 'sess-1')
    latestRequest().settle({ ak: 'AK', sk: 'SK' })

    await expect(answer).resolves.toEqual({ ak: 'AK', sk: 'SK', region: 'ap-southeast-3' })
  })

  it('carries a SecurityToken through when the form collected one', async () => {
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const answer = prompter.request(undefined, 'sess-1')
    latestRequest().settle({ ak: 'AK', sk: 'SK', securityToken: 'STS' })

    await expect(answer).resolves.toMatchObject({ securityToken: 'STS' })
  })

  it('resolves undefined when the person supplied nothing', async () => {
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const answer = prompter.request(undefined, 'sess-1')
    latestRequest().settle(undefined)

    await expect(answer).resolves.toBeUndefined()
  })

  it('does not ask at all when there is no session to render in', async () => {
    // `conversation.composer` is session-scoped: with no session there is
    // nowhere for the form to appear, so emitting would be a request nothing
    // can answer. Resolving immediately is what turns it into the caller's
    // failure message instead of a hang.
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')

    await expect(prompter.request(undefined, undefined)).resolves.toBeUndefined()
    expect(emitted).toEqual([])
  })
})

describe('createCredentialPrompter — one prompt at a time', () => {
  it('joins the open prompt instead of opening a second', async () => {
    // Two tools hitting the same missing credential must not stack two forms.
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const first = prompter.request(undefined, 'sess-1')
    const second = prompter.request(undefined, 'sess-1')

    expect(emitted).toHaveLength(1)
    latestRequest().settle({ ak: 'AK', sk: 'SK' })
    await expect(first).resolves.toMatchObject({ ak: 'AK' })
    await expect(second).resolves.toMatchObject({ ak: 'AK' })
  })

  it('asks again after the previous prompt settled', async () => {
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const first = prompter.request(undefined, 'sess-1')
    latestRequest().settle(undefined)
    await first

    void prompter.request(undefined, 'sess-1')
    expect(emitted).toHaveLength(2)
  })
})

describe('createCredentialPrompter — the wait ends when the call does', () => {
  it('settles undefined when the call is aborted', async () => {
    // The turn is over; a form still up would be asking about nothing.
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const controller = new AbortController()
    const answer = prompter.request(controller.signal, 'sess-1')

    controller.abort()

    await expect(answer).resolves.toBeUndefined()
  })

  it('settles immediately when the signal is already aborted', async () => {
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const controller = new AbortController()
    controller.abort()

    await expect(prompter.request(controller.signal, 'sess-1')).resolves.toBeUndefined()
  })

  it('does not let an aborted call settle the prompt that replaced it', async () => {
    // The bug this guards: a late abort from a finished call tearing down the
    // form the person is currently answering.
    const prompter = createCredentialPrompter(ctx, 'cn-north-4')
    const first = new AbortController()
    void prompter.request(first.signal, 'sess-1')
    latestRequest().settle(undefined)

    const second = prompter.request(undefined, 'sess-1')
    first.abort()
    requestAt(1).settle({ ak: 'AK2', sk: 'SK2' })

    await expect(second).resolves.toMatchObject({ ak: 'AK2' })
  })
})
