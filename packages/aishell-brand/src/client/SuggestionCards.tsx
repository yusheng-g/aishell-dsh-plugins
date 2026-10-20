/**
 * Example-prompt cards for the New-Session hero.
 *
 * ## Where this renders, and why there
 *
 * `conversation.input.dock` is the band between the hero workspace row and
 * the input card. It is a `list` slot, so this entry composes beside
 * whatever else occupies the band instead of competing for a seat — the
 * hero row's own seats (`conversation.hero.workspace`,
 * `conversation.hero.agentPreset`) are `single` and already held by official
 * occupants, which is the trap the account chip next door documents.
 *
 * ## When it renders
 *
 * The band itself renders in both the New-Session hero and the docked
 * session composer — it only needs a live input zone — so the gate is
 * `session.blank`, the same condition the account chip uses. `blank` is true
 * from the moment a New Session opens until the first turn is accepted:
 * exactly the window the cards exist for. Once the first message is sent the
 * strip renders nothing and the composer takes over.
 *
 * ## Carousel
 *
 * Three cards or fewer sit side by side with no controls — a strip with
 * nothing to scroll should not offer scrolling. More than three become a
 * carousel: the row scrolls horizontally, arrows step it one card at a
 * time, and it wraps at both ends. Wrapping rather than disabling the
 * arrow at an end keeps the two controls symmetric (an arrow that is
 * sometimes dead is a control a person has to think about), and it is what
 * the feature was asked for.
 *
 * The arrows hold the scroll container's position in a ref and clamp it
 * themselves rather than reading scrollLeft back from the DOM: the read
 * happens before the browser has applied a pending smooth scroll, so a
 * second click during the animation would compute from a stale position and
 * step backwards. The container's own scroll event re-syncs the ref, so a
 * manual trackpad scroll cannot desynchronize it.
 *
 * @module @huaweidevtools/aishell-dsh-brand/client/SuggestionCards
 */

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
// Type-only: pulls the Conversation slot contracts these props are typed
// against (the dock band, and the session standard kit it dispatches).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: merges the `aishell-brand` key into LocaleNamespaceMap.
import type {} from './locales.ts'
import { SUGGESTIONS, type Suggestion } from './suggestions.ts'
import { SuggestionIconArt } from './suggestion-icons.tsx'
import { ringLength, ringStart, ringStep, rewindTo } from './carousel.ts'

/** How many cards a full-width strip shows at once. */
const VISIBLE = 3

/** Full component props: the dock band's owner share + the session kit + `t`. */
export type SuggestionCardsProps =
  & PropsRuntime<'conversation.input.dock'>
  & PropsLocale<'aishell-brand'>

/** The bound translate function for this plugin's namespace. */
type Translate = TranslateNS<'aishell-brand'>

/** One card. */
function Card({ suggestion, onPick, t }: {
  readonly suggestion: Suggestion
  readonly onPick: (prompt: string) => void
  readonly t: Translate
}): ReactNode {
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const lit = hover || focus
  return (
    <button
      type="button"
      onClick={() => { onPick(t(suggestion.promptKey)) }}
      onPointerEnter={() => { setHover(true) }}
      onPointerLeave={() => { setHover(false) }}
      onFocus={() => { setFocus(true) }}
      onBlur={() => { setFocus(false) }}
      // The strip is a row of equal peers. The basis is `cqw` — a percentage of
      // the viewport container (see the `containerType` note on it), which is
      // what lets the three visible cards divide the visible width evenly even
      // though the track they sit in is many times wider. A plain `%` would
      // resolve against the track.
      //
      // `flex-shrink: 0` is load-bearing on a ring: the track is far wider
      // than the viewport, and a shrinkable card would be squeezed to nothing.
      style={{
        flex: `0 0 calc((100cqw - ${(VISIBLE - 1)} * var(--dsh-suggestion-gap)) / ${VISIBLE})`,
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        boxSizing: 'border-box',
        minWidth: 0,
        padding: '12px 14px',
        textAlign: 'left',
        font: 'inherit',
        cursor: 'pointer',
        color: 'var(--dsw-alias-label-primary)',
        background: lit ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsw-alias-bg-module-platform)',
        border: `1px solid ${lit ? 'var(--dsw-alias-border-l2)' : 'var(--dsw-alias-border-l3)'}`,
        borderRadius: 10,
        transition: 'background 120ms ease, border-color 120ms ease',
        // An outline, not a border swap: a border that appears on focus
        // reflows the card by a pixel and the row twitches under the ring.
        outline: focus ? '2px solid var(--dsw-alias-state-business-primary)' : 'none',
        outlineOffset: 2,
      }}
    >
      <span style={{ color: 'var(--dsw-alias-label-secondary)', marginTop: 1 }}>
        <SuggestionIconArt icon={suggestion.icon} />
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{
          fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
          fontWeight: 500,
          lineHeight: '20px',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}>
          {t(suggestion.titleKey)}
        </span>
        <span style={{
          fontSize: '12px',
          lineHeight: '16px',
          color: 'var(--dsw-alias-label-tertiary)',
          // Two lines then ellipsis: the gloss is a hint, and a card that
          // grows to fit a long one makes the whole row uneven.
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}>
          {t(suggestion.glossKey)}
        </span>
      </span>
    </button>
  )
}

/** One carousel arrow. */
function Arrow({ direction, label, onClick }: {
  readonly direction: 'prev' | 'next'
  readonly label: string
  readonly onClick: () => void
}): ReactNode {
  const [hover, setHover] = useState(false)
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      onPointerEnter={() => { setHover(true) }}
      onPointerLeave={() => { setHover(false) }}
      style={{
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 26,
        height: 26,
        padding: 0,
        cursor: 'pointer',
        color: 'var(--dsw-alias-label-secondary)',
        background: hover ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        border: 'none',
        borderRadius: 999,
        transition: 'background 120ms ease',
      }}
    >
      <svg aria-hidden width="14" height="14" viewBox="0 0 24 24">
        <path
          d={direction === 'prev' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
}

export function SuggestionCards(props: SuggestionCardsProps): ReactNode {
  // Every hook runs before the early return below: `blank` flips when the
  // first turn is accepted, and a render that skipped hooks React already
  // counted (error #300) would crash the whole dock band.
  const blank = props.useSession(session => session.blank)
  const setDraft = props.inputActions.setDraft
  // The framework-injected translate seat, present because the registration
  // declares `locale`. It reads the active locale at call time, so a language
  // switch re-renders every card without this component knowing about it.
  const t = props.t

  const n = SUGGESTIONS.length
  const ring = n > VISIBLE

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  // The ring position, 1-based over the rendered copies: position `n` is the
  // first card of the middle copy (see `ringStart`). A ref, not state: the
  // value changes on every arrow press and during the settle, and re-rendering
  // the strip for it would restart the CSS transition mid-flight.
  const posRef = useRef(ringStart(n))
  // One card's advance in px, measured from the DOM (card width + gap).
  const stepRef = useRef(0)
  // Whether the track is allowed to animate. Off while a rewind is applied,
  // so the jump is instant and invisible.
  const [animating, setAnimating] = useState(true)
  // Whether the ring has been measured; the arrows wait for it so they never
  // appear over a strip that cannot move.
  const [ready, setReady] = useState(!ring)

  /** Place the track at a position with no transition. */
  const snapTo = useCallback((pos: number): void => {
    const track = trackRef.current
    if (track === null) return
    track.style.transition = 'none'
    track.style.transform = `translate3d(${-pos * stepRef.current}px, 0, 0)`
  }, [])

  /** Animate the track to a position. */
  const slideTo = useCallback((pos: number): void => {
    const track = trackRef.current
    if (track === null) return
    track.style.transition = ''
    track.style.transform = `translate3d(${-pos * stepRef.current}px, 0, 0)`
  }, [])

  /**
   * Measure one step, then place the ring at its start.
   *
   * The step is read from a real card rather than computed from the viewport
   * width so the fraction in `Card`'s flex-basis and this number cannot drift
   * apart, and so a breakpoint change needs no constant updated here.
   */
  /**
   * Re-measure one step and re-apply the current position.
   *
   * The step is read from a real card rather than computed from the viewport
   * width so the `cqw` fraction in `Card`'s flex-basis and this number cannot
   * drift apart.
   *
   * Re-measuring is not optional. The first frame measures BEFORE the cards
   * have their final width: `containerType` and the `cqw` basis settle in a
   * later layout pass, so the first reading is a few percent too large (242px
   * where the settled card is 213px). A step kept from that frame puts every
   * position slightly too far along, which compounds — by the fourth card the
   * window has drifted a whole card and shows two cards plus a gap.
   */
  const remeasure = useCallback((): boolean => {
    const track = trackRef.current
    if (track === null) return false
    const first = track.firstElementChild as HTMLElement | null
    if (first === null) return false
    const gap = Number.parseFloat(getComputedStyle(track).columnGap) || 0
    const step = first.getBoundingClientRect().width + gap
    if (!(step > 0)) return false
    const changed = step !== stepRef.current
    stepRef.current = step
    if (changed) {
      // Re-apply the position under the new step without animating: the
      // window must show the same cards, and a transition here would make
      // every resize slide the strip sideways on its own.
      setAnimating(false)
      snapTo(posRef.current)
      window.requestAnimationFrame(() => { setAnimating(true) })
    }
    return true
  }, [snapTo])

  // Measure on mount and whenever the strip comes back (a New Session), then
  // park the ring at its start. The observer keeps the step honest across
  // window resizes and width changes in the surrounding composer — without
  // it the ring keeps the step from whenever it was first laid out, and every
  // position lands progressively further from where it should.
  useEffect(() => {
    if (!blank || !ring) return
    let cancelled = false
    const settle = (): void => {
      if (cancelled) return
      if (!remeasure()) {
        // Layout has not happened yet; try again next frame.
        frame = window.requestAnimationFrame(settle)
        return
      }
      posRef.current = ringStart(n)
      setAnimating(false)
      snapTo(posRef.current)
      // Let the browser apply the un-animated placement before transitions
      // are re-enabled, or the next slide animates from the wrong origin.
      window.requestAnimationFrame(() => {
        if (cancelled) return
        setAnimating(true)
        setReady(true)
        // Only now is there a real card to observe.
        const viewport = viewportRef.current
        if (viewport !== null) {
          observer = new ResizeObserver(() => { remeasure() })
          observer.observe(viewport)
        }
      })
    }
    let frame = window.requestAnimationFrame(settle)
    let observer: ResizeObserver | undefined
    return () => {
      cancelled = true
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [blank, ring, n, remeasure, snapTo])

  /**
   * Apply whichever rewind the settling position owes, then re-arm the
   * transition.
   *
   * Runs on `transitionend`, never before the slide: jumping to the twin
   * position first would put the destination on screen immediately and then
   * animate away from it, so a click at the seam would look like it skipped
   * a card. See the module note in carousel.ts.
   */
  const onSettle = useCallback((): void => {
    if (!ring) return
    const owed = rewindTo(posRef.current, n)
    if (owed === null) return
    posRef.current = owed
    setAnimating(false)
    snapTo(owed)
    window.requestAnimationFrame(() => { setAnimating(true) })
  }, [ring, n, snapTo])

  /** One arrow press. */
  const step = useCallback((delta: number): void => {
    if (!ring || !ready) return
    // `ringStep` settles any rewind still owed first, so a second click
    // during the animation cannot walk the window off the rendered copies.
    const { from, to } = ringStep(posRef.current, delta, n)
    if (from !== posRef.current) {
      posRef.current = from
      setAnimating(false)
      snapTo(from)
    }
    posRef.current = to
    // Re-enable the transition on the next frame so the snap above is not
    // animated, then slide.
    window.requestAnimationFrame(() => {
      setAnimating(true)
      slideTo(to)
    })
  }, [ring, ready, n, snapTo, slideTo])

  // The New-Session window, and only it. See the module note.
  if (!blank) return null
  if (n === 0) return null

  // Rendered COPIES times so the window always has neighbours to slide into;
  // a four-card ring cannot show positions 2 and 3 from a single copy.
  const cards = ring
    ? Array.from({ length: ringLength(n) }, (_, i) => SUGGESTIONS[i % n]!)
    : SUGGESTIONS

  const strip = (
    <div
      ref={viewportRef}
      data-aishell-suggestions={n}
      style={{
        // The clip the ring slides inside. `overflow: hidden` on a
        // transform-based track gives the ring clean edges: the next card is
        // already rendered one step away, so there is never a gap to fill.
        overflow: 'hidden',
        minWidth: 0,
        flex: '1 1 auto',
        // The cards size themselves against THIS element, not the track.
        // A percentage flex-basis would resolve against the track — which is
        // `max-content` wide, so every card would be as wide as all twelve.
        // A container query gives the cards a length (`cqw`) that means "this
        // element's width" with no JS measurement and no resize observer.
        containerType: 'inline-size',
      }}
    >
      <div
        ref={trackRef}
        data-aishell-suggestion-track={ring ? 'ring' : 'flat'}
        onTransitionEnd={onSettle}
        style={{
          display: 'flex',
          alignItems: 'stretch',
          gap: 'var(--dsh-suggestion-gap)',
          // `width: max-content` is load-bearing on a ring. The track is a
          // flex child of a flex row, so without it the track is sized to the
          // viewport and the twelve cards are squeezed into three slots —
          // cards stay 1/3 of the VIEWPORT and the ring never has anything to
          // slide to. max-content sizes it to the cards it actually holds.
          width: 'max-content',
          // The track is as wide as the cards it holds, and travels by
          // transform. A translate is composited, so the slide stays smooth
          // where a scrollLeft animation would repaint each frame.
          willChange: 'transform',
          transition: animating ? 'transform 320ms cubic-bezier(.22,.61,.36,1)' : 'none',
          transform: 'translate3d(0, 0, 0)',
        }}
      >
        {cards.map((suggestion, i) => (
          <Card
            // The same card appears in every copy, so the index is part of
            // the key — `id` alone would collide across copies.
            key={`${i}:${suggestion.id}`}
            suggestion={suggestion}
            onPick={setDraft}
            t={t}
          />
        ))}
      </div>
    </div>
  )

  return (
    <div
      style={{
        // The gap is a CSS variable so both the flex basis in Card and the
        // measured step read one number.
        ['--dsh-suggestion-gap' as string]: '8px',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
        // Bottom margin only: the band sits directly above the input card,
        // and the stack already spaces its own children.
        margin: '4px 0 8px',
      }}
    >
      {ring && ready && <Arrow direction="prev" label={t('suggestion.previous')} onClick={() => { step(-1) }} />}
      {strip}
      {ring && ready && <Arrow direction="next" label={t('suggestion.next')} onClick={() => { step(1) }} />}
    </div>
  )
}