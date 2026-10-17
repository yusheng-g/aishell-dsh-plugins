/**
 * Open DSH's Settings modal, landed on the AI Shell section.
 *
 * DSH exposes no service API for this — but it no longer has to: the modal's
 * state lives in the declarative owner store registered with the
 * `sidebar.settings` slot (`store: shellStore` in ui-settings-general), and a
 * shared-instance handle is reachable through the slot registry
 * (`ctx.slots.entries('sidebar.settings')[0].store.create()` — its `create`
 * is pinned to one instance, the same one the render machinery resolves, so
 * calling `openSection` here is the same write the panel's nav buttons make).
 * `openSection('aishell')` opens the modal AND selects our section in one
 * action; the section id is what our `settings.section` registration carries.
 *
 * The lookup is deliberately lazy (per click, not per apply): the entry's
 * presence depends on plugin load order and deployment, and resolving at
 * click time is what keeps this decoupled from when (or whether)
 * ui-settings-general activated.
 *
 * Fallback: when the entry or its store is not reachable (deployment without
 * the settings shell, a load-order miss), the trigger is the
 * `button[aria-haspopup="dialog"]` inside the `[data-slot="sidebar.settings"]`
 * outlet — a stable, slot-key + ARIA based selector rather than a hashed
 * CSS-module class. Clicking it is the same gesture the sidebar gear makes;
 * the panel then falls back to its first row (General), the pre-fix posture.
 *
 * Shared by both credential chips so they cannot diverge; the hero chip opens
 * Settings from the same affordance the composer chip uses.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/open-settings
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'

/** The Settings modal's trigger, identified by slot key and ARIA contract. */
const SETTINGS_TRIGGER_SELECTOR = '[data-slot="sidebar.settings"] button[aria-haspopup="dialog"]'

/** The settings-section id our registration carries (index.ts registers it). */
const AISHELL_SECTION_ID = 'aishell'

/**
 * Click DSH's Settings trigger on the user's behalf — the gear-click fallback.
 *
 * A missing trigger is reported on the console rather than thrown. There is
 * nothing to click when the sidebar has not mounted, and throwing inside a
 * click handler would surface as an unhandled rejection; but staying silent
 * would make a selector drift indistinguishable from a dead click, since a
 * `??=`-style no-op leaves no trace anywhere. The warning is the only signal
 * that this selector needs updating.
 *
 * Outside a DOM environment (the specs' Node run) there is no trigger to
 * click either — the same warning fires and nothing throws.
 */
export function openSettings(): void {
  if (typeof document === 'undefined') {
    console.warn(
      `[aishell] Settings trigger not reachable (no DOM); the chip's click opens nothing.`,
    )
    return
  }
  const trigger = document.querySelector<HTMLButtonElement>(SETTINGS_TRIGGER_SELECTOR)
  if (trigger === null) {
    console.warn(
      `[aishell] Settings trigger not found (${SETTINGS_TRIGGER_SELECTOR}); ` +
        `DSH's sidebar layout may have changed — the chip's click opens nothing.`,
    )
    return
  }
  trigger.click()
}

/** The chip-facing open callback shape (ctx already bound in apply). */
export type OpenSettingsCallback = () => void

/**
 * Open the Settings modal on the AI Shell section, falling back to the
 * gear click (which lands on General) when the shared shell store is not
 * reachable through the slot registry.
 *
 * @param ctx - client root context (the slots service's registry).
 */
export function openAishellSettings(ctx: ClientContext): void {
  // Lazy per click: the entry exists only while ui-settings-general's
  // registration is live, and this must not couple to its activation order.
  // The store's `create` is pinned to the one shared instance (see the module
  // note), so this action writes the very state the modal renders from — an
  // entry without a store seat, or an absent entry, falls through to the
  // click. `sidebar.settings` is a single-cell slot; the first entry is the
  // only one.
  const entry = ctx.slots.entries('sidebar.settings')[0]
  const store = entry?.store
  if (store !== undefined) {
    // The stored declaration is always a resolved handle at rest (the registry
    // mints exclusive factories into per-entry handles at register time), so
    // the `StoreFactory` member of the union is a type-level ghost here; the
    // cast mirrors what the base's own tests do to drive this same store. The
    // shape is ui-settings-general's shell store: state + its action table,
    // draft-first as ActionsDecl requires.
    const handle = store as EngineStoreHandle<
      { open: boolean; activeId: string | undefined },
      { openSection(draft: { open: boolean; activeId: string | undefined }, id: string): void }
    >
    handle.create().actions.openSection(AISHELL_SECTION_ID)
    return
  }
  openSettings()
}

