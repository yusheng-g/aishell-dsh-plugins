/**
 * Open DSH's Settings modal.
 *
 * DSH exposes no service API for this — the modal's open state is
 * component-local inside `SettingsRoot`, toggled only by its trigger button.
 * The trigger is the `button[aria-haspopup="dialog"]` inside the
 * `[data-slot="sidebar.settings"]` outlet, which is a stable, slot-key + ARIA
 * based selector rather than a hashed CSS-module class. Clicking it is the
 * same gesture the sidebar gear makes.
 *
 * Shared by both credential chips so they cannot diverge; the hero chip opens
 * Settings from the same affordance the composer chip uses.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/open-settings
 */

/** The Settings modal's trigger, identified by slot key and ARIA contract. */
const SETTINGS_TRIGGER_SELECTOR = '[data-slot="sidebar.settings"] button[aria-haspopup="dialog"]'

/**
 * Click DSH's Settings trigger on the user's behalf.
 *
 * A missing trigger is reported on the console rather than thrown. There is
 * nothing to click when the sidebar has not mounted, and throwing inside a
 * click handler would surface as an unhandled rejection; but staying silent
 * would make a selector drift indistinguishable from a dead click, since a
 * `??=`-style no-op leaves no trace anywhere. The warning is the only signal
 * that this selector needs updating.
 */
export function openSettings(): void {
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