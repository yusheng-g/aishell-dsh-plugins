# Cross-workspace recent sessions (Recents)

A collapsible list of the most recent sessions across every workspace, shown
above the workspace groups in the AI Shell sidebar.

## 1. Background and problem

The sidebar groups sessions by workspace. Working across projects means
switching between groups to find "the conversation I just had"; there is no
single list sorted by recency. The issue's approach note treated the on-disk
workspace schema as provisional ("以实测 schema 为准"). The client controllers
`ctx.sessions.list` and `ctx.workspaces.list` are the measured contract: both
are observable and publish every listed session with its title, `cwd`,
`updatedAt` and blank/running state, plus workspace rows, their `sessionIds`
and the registry-global archive set.

**Quantified baseline:** the sidebar offers per-workspace groups only; a person
must remember which workspace a recent session belongs to. The block adds one
cross-workspace list capped at `DEFAULT_RECENTS_LIMIT = 20` rows, defaulting to
a 24-hour/7-day filter set and a collapsible header.

## 2. Goals and non-goals

**Goals**

- One list aggregating every workspace, newest first by durable `updatedAt`.
- Data from public client controllers, observed — no polling of a private
  schema, no disk reads.
- A new session, rename, archive or re-sort reaches the block on the next
  notification ("one refresh").
- Coexists with workspace grouping; never reorders or replaces it.
- Keyboard navigation: Up/Down + Enter while focused; never consumes a modified
  key, so shell shortcuts keep working.
- View state (fold, filters) survives restarts; malformed storage falls back by
  itself and never blocks the sidebar.

**Non-goals**

- Does not change workspace groups, their order, expansion, or header controls.
- Does not touch session data: all reads go through the public controllers;
  nothing is written except the two view-state fields.
- Does not touch the desktop asar/digest-protected tree or other plugins' slots.

## 3. Design

### 3.1 Data path

```
ctx.sessions.list ──┐
                    ├─ store (subscribe) → buildRecents → Recents.tsx
ctx.workspaces.list ─┘
```

`buildRecents` is a pure transform: filter archived (default hidden; can
include-only or include archived), filter workspace, filter time range
(`any` / `24 h` / `7 d`), exclude blank drafts, sort by `updatedAt` descending,
apply `limit` (default 20). It renders relative time buckets (just now, minutes,
hours, yesterday, days, then date) and a muted workspace label; long titles
truncate with the full title on hover.

### 3.2 Reaching the sidebar

The sidebar's workspace region is the `single` slot `sidebar.workspaces`, owned
by `ui-workspace`; there is no second seat a plugin can fill. The block is
injected at runtime (the same pattern `aishell-brand` uses):

- anchors on `[data-sidebar-workspace-header]` and `[data-sidebar-list-area]`,
  attributes the host writes itself (never CSS-module hashes);
- inserts between them inside the header's parent;
- requires `[data-sidebar-scrollport]` (present only while the sidebar is wide),
  so the 56px rail stays clean;
- a missing anchor removes the block and keeps watching; a later mutation
  restores it. `MutationObserver` drives re-insertion; the loader disposer
  stops the observer, unmounts the React root and removes the host.

This is a shadow, not a force: if the host removes or renames the anchor, the
block degrades to absent without throwing.

### 3.3 Persistence

Two view-state pieces — `collapsed` and the filter — live under the key
`aishell-recents:v1` in the Page's `localStorage` (the same place the shell's
workspace browser keeps its grouping and archive filter). Unreadable storage
opens with defaults; an invalid field falls back alone; a saved filter naming a
deleted workspace displays "all workspaces" while keeping the stored id, so
restoring the workspace restores the filter.

### 3.4 UI surface

- Collapsible header above workspace groups; row opens the owning session
  directly; muted workspace label; full title on hover.
- Workspace filter and time-range filter in the header; optional "new session"
  action when the shell exposes one.
- Accessible list semantics with roving active index clamped to list length.

## 4. Performance and reliability

- Rendering is bounded by `DEFAULT_RECENTS_LIMIT = 20`; the source list may be
  large, but the view is capped.
- All reads come from observable controllers; no polling, no private schema.
- Missing anchors/window mutations degrade gracefully to no block, never an
  exception to the host.
- Storage failure is contained per field; corrupt entries do not block sidebar
  render.

## 5. Testing

Tests cover aggregation (ordering, archive visibility, workspace and time
filters, blank-draft exclusion, cap, relative-time buckets), persistence
(round-trip, malformed input, storage failure), the store (live source updates,
persisted actions, workspace-deletion fallback, navigation, disposal) and the
mount (placement, single mount, anchor loss, rail collapse, unmount).

## 6. Extension points

- The list source is the controllers; a new session field from the host
  controller reaches the block without reading new storage.
- The block is a shadow over stable data attributes; when the sidebar exposes
  its own recent-session slot in the future, the mount can move into it without
  changing `buildRecents`.
