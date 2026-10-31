/**
 * The credential form's visibility state machine.
 *
 * One door: a chip opens the form, a save or a cancel closes it. The spec pins
 * the two properties that matter at that size — an open while already open must
 * not remount the component (it would discard what the person typed), and every
 * way out must withdraw the interaction, because a published-but-never-withdrawn
 * interaction leaves the form on screen and nothing throws.
 */

import { describe, it, expect, beforeEach } from 'vitest'

const { createCredentialFormVisibility } = await import('../src/client/credential-form-visibility.ts')

/** Interactions published so far, and how many were withdrawn. */
let published: Array<{ kind: string, key: string, sessionId: unknown }> = []
let withdrawn = 0

beforeEach(() => {
  published = []
  withdrawn = 0
})

/** Build a state machine over the recording publisher. */
function make() {
  return createCredentialFormVisibility((interaction) => {
    published.push(interaction as never)
    return () => { withdrawn += 1 }
  })
}

describe('credential form visibility', () => {
  it('publishes nothing until opened', () => {
    const visibility = make()
    expect(visibility.current()).toBeUndefined()
    expect(published).toHaveLength(0)
  })

  it('publishes one interaction for the opening session', () => {
    const visibility = make()
    visibility.open('session-1')

    expect(published).toHaveLength(1)
    expect(visibility.current()?.sessionId).toBe('session-1')
    expect(visibility.current()?.kind).toBe('aishell-credential-form')
  })

  it('does not republish when already open', () => {
    // A second interaction would carry a new `key`, the framework remounts on a
    // key change, and the person's half-typed AK/SK is gone.
    const visibility = make()
    visibility.open('session-1')
    const first = visibility.current()

    visibility.open('session-1')
    visibility.open('session-2')

    expect(published).toHaveLength(1)
    expect(visibility.current()).toBe(first)
  })

  it('withdraws on close', () => {
    const visibility = make()
    visibility.open('session-1')
    visibility.close()

    expect(withdrawn).toBe(1)
    expect(visibility.current()).toBeUndefined()
  })

  it('treats a close with nothing open as a no-op', () => {
    const visibility = make()
    expect(() => { visibility.close() }).not.toThrow()
    expect(withdrawn).toBe(0)
  })

  it('withdraws on dispose, so a reload cannot leave the form on screen', () => {
    const visibility = make()
    visibility.open('session-1')
    visibility.dispose()

    expect(withdrawn).toBe(1)
    expect(visibility.current()).toBeUndefined()
  })

  it('reopens after a close, with a fresh key', () => {
    // A new key is what makes the reopened form mount empty rather than showing
    // the previous session's typed values.
    const visibility = make()
    visibility.open('session-1')
    const first = visibility.current()?.key
    visibility.close()
    visibility.open('session-1')

    expect(published).toHaveLength(2)
    expect(visibility.current()?.key).not.toBe(first)
  })

  it('gives each interaction a distinct key', () => {
    // The key is the framework's render identity; two forms sharing one would
    // look like the same presentation and not remount.
    const visibility = make()
    visibility.open('session-1')
    const first = visibility.current()?.key
    visibility.close()
    visibility.open('session-2')

    expect(visibility.current()?.key).not.toBe(first)
  })
})