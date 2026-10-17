/**
 * Open-settings landing — the section the credential chips' Settings entry
 * point selects.
 *
 * The bug this file exists for: both chips opened DSH's Settings by clicking
 * the sidebar gear, and the gear's handler only opens the modal — activeId
 * stays undefined, so the panel falls back to its first row and the chips'
 * click landed on General instead of the AI Shell section the chips exist to
 * reach.
 *
 * The contract these pin: when the settings shell's shared store is reachable
 * through the slot registry (the base registers `sidebar.settings` with a
 * shared-instance store seat), the click drives `openSection('aishell')` —
 * open AND select in one action. When it is not (deployment without the
 * shell, load-order miss), the gear-click fallback runs and nothing throws.
 */

import { describe, it, expect, vi } from 'vitest'
import { openAishellSettings } from '../src/client/open-settings.ts'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'

/** A shell-store handle stand-in recording openSection calls. */
function makeShellStore(): {
  handle: { create: () => { actions: { openSection: (id: string) => void } } }
  opened: string[]
} {
  const opened: string[] = []
  return {
    opened,
    handle: {
      create: () => ({
        actions: {
          openSection: (id: string) => { opened.push(id) },
        },
      }),
    },
  }
}

/** A ctx stand-in whose slots registry carries the given sidebar.settings entries. */
function makeCtx(entries: readonly StoredEntry[]): { slots: { entries: (key: string) => readonly StoredEntry[] } } {
  return { slots: { entries: (key: string) => (key === 'sidebar.settings' ? entries : []) } }
}

describe('openAishellSettings — the shared shell store path', () => {
  it('drives openSection with the aishell section id', () => {
    // THE fix: the chips' click must land on our settings section, not on
    // whatever row the panel's first-row fallback picks (General).
    const shell = makeShellStore()
    const entry = { store: shell.handle } as unknown as StoredEntry

    openAishellSettings(makeCtx([entry]) as never)

    expect(shell.opened).toEqual(['aishell'])
  })

  it('resolves the store lazily per call, so a late registration is picked up', () => {
    // The lookup must not cache at apply time: ui-settings-general's
    // activation order relative to this plugin is unconstrained.
    const shell = makeShellStore()
    const entry = { store: shell.handle } as unknown as StoredEntry
    const empty = makeCtx([]) as never

    openAishellSettings(empty)
    openAishellSettings(makeCtx([entry]) as never)

    expect(shell.opened).toEqual(['aishell'])
  })
})

describe('openAishellSettings — the gear-click fallback', () => {
  it('falls back to the trigger click when no entry is registered', () => {
    // jsdom-free Node run: document is undefined, so the fallback's querySelector
    // cannot even run. The contract that matters here: no throw, and the shell
    // store (were one mounted) is untouched.
    const shell = makeShellStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      expect(() => { openAishellSettings(makeCtx([]) as never) }).not.toThrow()
      expect(shell.opened).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  it('falls back when the entry carries no store seat', () => {
    // A deployment may occupy sidebar.settings without declaring a store —
    // the same posture as a foreign settings shell.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      expect(() => { openAishellSettings(makeCtx([{} as StoredEntry]) as never) }).not.toThrow()
    } finally {
      warn.mockRestore()
    }
  })
})
