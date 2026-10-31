/**
 * Which page the credential card opens on.
 *
 * One property matters here, and it is the one a person notices immediately
 * when it is wrong: **someone who already has a credential is not asked how
 * they would like to obtain one.** The card opened onto the choice page for
 * them, so an authenticated user clicking their own account chip was offered
 * "sign in with a browser / I have an AK/SK" as though they had nothing.
 *
 * The rest of the table is about the two ways a choice page can fail to exist —
 * no browser route on this deployment, or no answer from the probe yet.
 */

import { describe, it, expect } from 'vitest'
import { afterClear, startPage } from '../src/client/start-page.ts'

describe('the page a credential card opens on', () => {
  it('opens on the form when a credential is already stored', () => {
    // The bug this table exists for. The choice page asks how to obtain a
    // credential; someone who has one is asking something else.
    expect(startPage({ browserAvailable: true, alreadyConfigured: true })).toBe('manual')
  })

  it('opens on the choice page for a first-time configuration', () => {
    // The case the choice page was built for: no credential yet, and a browser
    // route available to offer alongside the form.
    expect(startPage({ browserAvailable: true, alreadyConfigured: false })).toBe('choose')
  })

  it('opens on the form when there is no browser route', () => {
    // Nothing to choose between, so the choice page does not exist here —
    // whether or not a credential is stored.
    expect(startPage({ browserAvailable: false, alreadyConfigured: false })).toBe('manual')
    expect(startPage({ browserAvailable: false, alreadyConfigured: true })).toBe('manual')
  })

  it('answers nothing while the probe is still running', () => {
    // The honest value for "not decided". Choosing here is what made the AK/SK
    // fields appear and get replaced a moment later.
    expect(startPage({ browserAvailable: undefined, alreadyConfigured: false })).toBeUndefined()
    expect(startPage({ browserAvailable: undefined, alreadyConfigured: true })).toBeUndefined()
  })
})

describe('the page after a credential is cleared', () => {
  it('offers the choice again when a browser route exists', () => {
    // Clearing puts the person back where someone with no credential stands,
    // and the choice page is the only route to the browser login from here.
    expect(afterClear({ browserAvailable: true })).toBe('choose')
  })

  it('stays on the form when there is no browser route', () => {
    // Without one, the form is the only surface — nothing to go back to.
    expect(afterClear({ browserAvailable: false })).toBe('manual')
  })

  it('stays on the form when the probe never answered', () => {
    // An unanswered probe means no known browser route, which is the same
    // situation as a negative one.
    expect(afterClear({ browserAvailable: undefined })).toBe('manual')
  })
})
