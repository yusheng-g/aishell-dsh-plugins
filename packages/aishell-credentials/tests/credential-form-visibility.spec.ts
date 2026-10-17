/**
 * Credential form visibility — when the form is up, and every way it comes down.
 *
 * The bug this file exists for: a submit stores the credential, the Host clears
 * the waiting session, and the form stayed on screen because the "no request"
 * branch returned early instead of withdrawing. Nothing threw; the only symptom
 * was a dialog that would not close.
 *
 * Every case here is a transition the Host or a chip can drive, so every one
 * is worth pinning: an unwithdrawn interaction is invisible to the type
 * system. The manual open/close cases pin the same class of defect from the
 * other door — a manual form that ignores its close leaves the composer taken
 * over with nothing waiting, and a close that takes down a Host-owned form
 * strands the blocked tool call.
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
    expect(visibility.manual()).toBe(false)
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

describe('CredentialFormVisibility — manual open/close', () => {
  it('publishes a manual interaction for the chip\'s session', () => {
    const visibility = makeVisibility()

    visibility.open('sess-1')

    expect(published).toHaveLength(1)
    expect(publishedAt(0).sessionId).toBe('sess-1')
    expect(publishedAt(0).manual).toBe(true)
    expect(visibility.manual()).toBe(true)
  })

  it('a second open while any form is up is a no-op', () => {
    // The chip's click must not remount the form and discard typed input —
    // through either door the form came up by.
    const visibility = makeVisibility()
    visibility.open('sess-1')

    visibility.open('sess-1')
    visibility.open('sess-2')

    expect(published).toHaveLength(1)
    expect(withdrawn).toEqual([])
    expect(visibility.current()?.sessionId).toBe('sess-1')
  })

  it('a chip click on a Host-driven form is a no-op', () => {
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.open('sess-1')

    expect(published).toHaveLength(1)
    expect(publishedAt(0).manual).toBe(false)
  })

  it('close withdraws a manually-opened form', () => {
    const visibility = makeVisibility()
    visibility.open('sess-1')

    visibility.close()

    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(visibility.current()).toBeUndefined()
    expect(visibility.manual()).toBe(false)
  })

  it('close is a no-op on a Host-driven form', () => {
    // THE stranded-call case: the blocked tool call owns the form, and only
    // the request's end (sync '') may take it down.
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.close()

    expect(withdrawn).toEqual([])
    expect(visibility.current()?.sessionId).toBe('sess-1')
  })

  it('close is idempotent about an empty state', () => {
    const visibility = makeVisibility()

    visibility.close()
    visibility.close()

    expect(withdrawn).toEqual([])
  })
})

describe('CredentialFormVisibility — the two sources meeting', () => {
  it('a Host request replaces a manual form for a different session', () => {
    // A blocked call outranks a form the person opened to browse.
    const visibility = makeVisibility()
    visibility.open('sess-1')

    visibility.sync('sess-2')

    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(published).toHaveLength(2)
    expect(visibility.current()?.sessionId).toBe('sess-2')
    expect(visibility.manual()).toBe(false)
  })

  it('a Host request for the manual form\'s session takes the form over by republishing', () => {
    // THE takeover bug this pins: the published interaction object is what
    // the component reads, the pending-interaction domain compares and
    // projects by REFERENCE, and mutating a `manual` field on it notifies no
    // one. A takeover that only flips a local variable leaves the form
    // showing the manual title with a cancel button that closes the form the
    // blocked call now owns — stranding the call. The fix republishes with a
    // request-owned interaction: new `key` (a remount — the half-typed
    // fields are cleared, accepted) and `manual: false` on the object the
    // renderer actually hands over.
    const visibility = makeVisibility()
    visibility.open('sess-1')

    visibility.sync('sess-1')

    expect(published).toHaveLength(2)
    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(publishedAt(1).sessionId).toBe('sess-1')
    expect(publishedAt(1).manual).toBe(false)
    expect(visibility.current()).toBe(publishedAt(1))
    expect(visibility.manual()).toBe(false)
    // And the request's end still takes it down — through the request path,
    // not the manual one.
    visibility.sync('')
    expect(withdrawn).toEqual([publishedAt(0).key, publishedAt(1).key])
    expect(visibility.current()).toBeUndefined()
  })

  it('a re-push for the session a request already owns republishes nothing', () => {
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.sync('sess-1')

    expect(published).toHaveLength(1)
    expect(withdrawn).toEqual([])
    expect(publishedAt(0).manual).toBe(false)
  })

  it('a request ending does not fall back to a manual form', () => {
    // The person answered (or declined) the request; the form has served its
    // purpose and staying up would be a stale surface.
    const visibility = makeVisibility()
    visibility.sync('sess-1')

    visibility.sync('')

    expect(visibility.current()).toBeUndefined()
    expect(visibility.manual()).toBe(false)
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
    // The plugin fiber going away must not leave a form with no owner —
    // whichever door it came up by.
    const visibility = makeVisibility()
    visibility.open('sess-1')
    // The request replacing the manual form already withdrew the first; the
    // dispose must withdraw the request's.
    visibility.sync('sess-2')
    expect(withdrawn).toEqual([publishedAt(0).key])

    visibility.dispose()

    expect(withdrawn).toEqual([publishedAt(0).key, publishedAt(1).key])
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

  it('survives a manual open → close → reopen cycle', () => {
    const visibility = makeVisibility()
    visibility.open('sess-1')
    visibility.close()

    visibility.open('sess-1')

    expect(published).toHaveLength(2)
    expect(withdrawn).toEqual([publishedAt(0).key])
    expect(visibility.current()?.sessionId).toBe('sess-1')
    expect(visibility.manual()).toBe(true)
  })
})
