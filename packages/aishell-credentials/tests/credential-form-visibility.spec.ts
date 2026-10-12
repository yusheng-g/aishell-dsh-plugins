/**
 * Credential form visibility — when the form is up, and every way it comes down.
 *
 * The bug this file exists for: a submit stores the credential, the Host clears
 * the waiting session, and the form stayed on screen because the "no request"
 * branch returned early instead of withdrawing. Nothing threw; the only symptom
 * was a dialog that would not close.
 *
 * Every case here is a transition the Host can drive, so every one is worth
 * pinning: an unwithdrawn interaction is invisible to the type system.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  createCredentialFormVisibility,
  type CredentialFormVisibility,
} from '../src/client/credential-form-visibility.ts'
import type { CredentialFormInteraction } from '../src/client/CredentialFormInteraction.ts'

/** Interactions handed to the publisher, in order. */
let published: CredentialFormInteraction[] = []

/**
 * The published interaction at `index`, with the presence check done once.
 * `noUncheckedIndexedAccess` types every index as possibly undefined; the
 * tests assert a length first, and this is where that becomes a value.
 */
function publishedAt(index: number): CredentialFormInteraction {
  const [entry] = published.slice(index, index + 1) as [CredentialFormInteraction]
  expect(entry).toBeDefined()
  return entry
}
/** Withdrawals the publisher's disposers performed, by interaction key. */
let withdrawn: string[] = []

function makeVisibility(): CredentialFormVisibility {
  return createCredentialFormVisibility((interaction) => {
    published.push(interaction)
    return () => { withdrawn.push(interaction.key) }
  })
}

beforeEach(() => {
  published = []
  withdrawn = []
})

describe('CredentialFormVisibility — showing the form', () => {
  it('publishes an interaction for the waiting session', () => {
    const visibility = makeVisibility()

    visibility.sync('sess-1')

    expect(published).toHaveLength(1)
    expect(visibility.current()?.sessionId).toBe('sess-1')
  })

  it('publishes nothing while no session is waiting', () => {
    const visibility = makeVisibility()

    visibility.sync('')

    expect(published).toEqual([])
    expect(visibility.current()).toBeUndefined()
  })

  it('does not republish for the same session', () => {
    // A re-render must not remount the form: a new `key` would discard
    // whatever the person had already typed.
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.sync('sess-1')
    visibility.sync('sess-1')

    expect(published).toHaveLength(1)
    expect(withdrawn).toEqual([])
  })
})

describe('CredentialFormVisibility — taking the form down', () => {
  it('withdraws when the waiting session clears', () => {
    // THE regression: this is the successful-submit path. The Host clears the
    // field once the credential is stored, and the form must go away.
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.sync('')

    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(visibility.current()).toBeUndefined()
  })

  it('is idempotent about clearing an empty state', () => {
    const visibility = makeVisibility()

    visibility.sync('')
    visibility.sync('')

    expect(withdrawn).toEqual([])
  })

  it('replaces the presentation when a different session asks', () => {
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.sync('sess-2')

    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(published).toHaveLength(2)
    expect(visibility.current()?.sessionId).toBe('sess-2')
  })

  it('withdraws on dispose', () => {
    // The plugin fiber going away must not leave a form with no owner.
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.dispose()

    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(visibility.current()).toBeUndefined()
  })

  it('survives a show → clear → show cycle', () => {
    const visibility = makeVisibility()

    visibility.sync('sess-1')
    visibility.sync('')
    visibility.sync('sess-1')

    expect(published).toHaveLength(2)
    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(visibility.current()?.sessionId).toBe('sess-1')
  })
})
