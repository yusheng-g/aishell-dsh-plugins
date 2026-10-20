/**
 * The New-Session example cards, and the shapes they need.
 *
 * One array drives the whole strip: add or reorder a card by editing
 * `SUGGESTIONS` and adding its three keys to `locales.ts`, and nothing else.
 * The row renders whatever it is given — three or fewer display side by side
 * with no arrows, more than three become a carousel.
 *
 * ## This file holds no copy
 *
 * Every string a person reads — the card title, its one-line gloss, and the
 * prompt a click inserts — lives in `locales.ts`, addressed by the keys here.
 * A card whose text were inlined would be readable in exactly one language,
 * and the prompt it inserted would start a conversation in that language no
 * matter what the reader's locale was.
 *
 * The three keys per card are separate rather than one blob because the
 * surfaces differ: the card shows `title` and `gloss` (both clamped — one
 * line and two lines — so a long string ellipsizes instead of breaking the
 * row), while `prompt` goes to the composer and is never displayed on the
 * card. A prompt that only restates its title makes the click pointless;
 * written as a pair, the prompt carries the context and the expected output
 * that make the first message worth sending without editing.
 *
 * ## Sizing, when editing copy
 *
 * Three cards share one row, which at the default column leaves roughly 150px
 * per title — about seven CJK glyphs, or noticeably more Latin ones. Measured
 * against the shipped set: every title fits at 560px and above, and all four
 * clip below ~460px. Keep them within a couple of characters of each other —
 * the longest one is otherwise the only card that ever shows an ellipsis,
 * which reads as a bug rather than as a long name.
 *
 * @module @huaweidevtools/aishell-dsh-brand/client/suggestions
 */

import type { AishellBrandLocaleKey } from './locales.ts'

/** One example card: what it looks like, and what a click inserts. */
export interface Suggestion {
  /**
   * Stable identity for React keys and for the carousel's position maths.
   * Not shown to anyone — it names the dictionary key prefix, so renaming it
   * means renaming three keys in `locales.ts`.
   */
  readonly id: string
  /** Icon key resolved by {@link SuggestionIconArt}. */
  readonly icon: SuggestionIcon
  /** Dictionary key for the card's one-line title. */
  readonly titleKey: AishellBrandLocaleKey
  /** Dictionary key for the line under the title. */
  readonly glossKey: AishellBrandLocaleKey
  /** Dictionary key for the text inserted into the composer. */
  readonly promptKey: AishellBrandLocaleKey
}

/** The icon set this strip can draw. Keys are local to this plugin. */
export type SuggestionIcon = 'cloud' | 'deploy' | 'architecture' | 'cost'

/**
 * The cards, in display order.
 *
 * Order matters only for the ring's starting window: the strip opens on the
 * first {@link VISIBLE} cards, so the first entries are the ones a person
 * sees without pressing an arrow.
 */
export const SUGGESTIONS: readonly Suggestion[] = [
  {
    id: 'inventory',
    icon: 'cloud',
    titleKey: 'suggestion.inventory.title',
    glossKey: 'suggestion.inventory.gloss',
    promptKey: 'suggestion.inventory.prompt',
  },
  {
    id: 'deploy',
    icon: 'deploy',
    titleKey: 'suggestion.deploy.title',
    glossKey: 'suggestion.deploy.gloss',
    promptKey: 'suggestion.deploy.prompt',
  },
  {
    id: 'enterprise',
    icon: 'architecture',
    titleKey: 'suggestion.enterprise.title',
    glossKey: 'suggestion.enterprise.gloss',
    promptKey: 'suggestion.enterprise.prompt',
  },
  {
    id: 'billing',
    icon: 'cost',
    titleKey: 'suggestion.billing.title',
    glossKey: 'suggestion.billing.gloss',
    promptKey: 'suggestion.billing.prompt',
  },
]