# Session sharing and import

How a conversation leaves one AI Shell instance as a link, and how the reader's
instance rebuilds it as a session of its own.

## 1. Background and problem

A conversation is stored on the machine that ran it. Sharing means two separate
acts with different owners:

1. **Share** — read a stored session, build a package, upload it to a share
   service and answer a link.
2. **Import** — read a package, rebuild it as a session the reader owns.

Neither act fits in the Page alone: reading a session needs the session store
and writing a copy needs the persistence backend, both of which live in the
Host. The Page owns the link family and the dialog because
`ctx.aishellDeepLinks` and `shell.overlay` exist there. So the design is two
halves joined by a link family (`deeplink.md`) and a Host route.

**Quantified baseline.** Before this plugin the share link family had zero
claimants; `packages/aishell-share` adds one family (`share`), one Host route
(`/api/aishell/share`), one menu row and a dialog state machine, backed by the
session store (`sessionQuery`, `sessionPersistence`, `connection` are the
declared `inject` services). The plugin first published to npm on 2026-11-13 and ships version `0.0.45`
(2026-12-22; 25 published versions).

## 2. Goals and non-goals

**Goals**

- One `share` link family with exactly one claimant; a second claim throws.
- Sharing is an explicit act: the dialog states what will leave the machine and
  uploads only when the person presses the upload button.
- An import produces a **stored** session (listed, persistent, resumable), not
  an in-memory attachment.
- A cancelled import leaves nothing behind.
- Sharing a single message cuts at a Turn boundary, never mid-Turn.

**Non-goals**

- No filtering or separate privacy switch; there is one disclosure and it names
  the whole conversation (tool calls included).
- No automatic sharing and no link created without a user press.
- No cross-instance session reference: the copy is a new session, owner is the
  reader's instance.

## 3. Vocabulary

| Term | Meaning |
|---|---|
| family | Hostname part of an `aishell://` link; this plugin owns `share` |
| kind | Resource kind inside the family; today `session` |
| id | Opaque resource id after the kind; path segments after it belong to the id |
| package | The uploadable unit: conversation events plus rewritten references |
| cut | Where a message share stops: the last `turn/end` at or after the message |

## 4. Interface

```ts
ctx.aishellDeepLinks.claim('share', (url: URL) => {
  if (readShareId(url) === undefined) return
  machine.openLink(url.href)
})
```

`readShareId` is the whole admission: it checks the family and the kind, and
returns the id. A pasted link that does not name the family is rejected before
any lookup — `https://example.com/a/b` never yields `b` as a share id. A link
with an unknown kind is not an error (a sender may be a newer version).

**Host route.** `/api/aishell/share` (document-relative `api/aishell/share`),
registered through `connection.fetch`; it requires an authenticated session.
The route exposes exactly two operations — share (read/build/upload/answer the
link) and import (read package/rebuild session).

**Config.** `serviceOrigin` is required and has **no built-in default**: the
endpoint belongs to the AIShell instance, and a compiled-in default would send
a conversation to a host the person never agreed to. The bundle's
`cordis.patch.yml` supplies it from an environment variable so the address can
be repointed without republishing the package.

**Three entry points.** An incoming link (preview, then ask the reader to pick
a workspace directory); the Workspace context-menu "import" row (known
directory, `enter-link` state); the message action / "Share session" menu row
(share whole session or a message).

## 5. Sharing

The dialog shows a disclosure naming what is sent — the whole conversation, tool
calls included — and the upload happens on the button press. A package carries
the events that make a conversation and nothing else. References between events
(`surfaceOp` ranges, `sourceEventSeqs`, a title's `messageSeqs`) are rewritten
to positions in the package, so the reader never needs the source log's
numbering.

**Cutting at a Turn.** A per-message share action lives at the tail of a Turn;
the cut is made at the last `turn/end` at or after the message. Cutting at a
message would leave `step/start` without `step/end`, drop tool events the
message refers to, and fail `validateStoredEvents` on import. A message in an
unclosed Turn has no boundary: `cutForMessage` returns
`{ ok: false, reason: 'message-not-found' | 'turn-not-complete' }` and the
caller is told, rather than sending an unbalanced log.

## 6. Importing

```
validate → sessionPersistence.create → append → flush → close
```

- **Validation first:** `readPackage` and `validateStoredEvents` run before
  `create`; version and shape are checked; malformed input is refused.
- **Stored, not attached:** a copy that existed only in the live store would
  not appear in the sidebar, would disappear on restart, and would reject its
  own first message (the resume path opens the id for write). Writing the log
  is the whole rebuild; opening the copy later is the ordinary resume path.
- **Workspace is the reader's choice:** the copy is filed under a workspace
  directory the reader picks; a header without a directory is invalid (it would
  exist without ever appearing in the sidebar). A workspace's own menu import
  uses that workspace's directory without asking.
- **Cancel:** closing the dialog aborts the request; the abort travels to the
  Host's `request.signal` and reaches `append` itself. Before `append` no file
  is written; after `append` the copy exists, because the reader cancelled the
  dialog, not the session. Persistence has no delete.

## 7. Failure and safety

- A share whose service is unreachable returns a typed `ServiceFailure`; the
  dialog shows it without leaving a half-uploaded state visible.
- A malformed package is refused before `create`; no partial session exists.
- The share route requires an authenticated session; the dialog is rendered in
  `shell.overlay` and the family claim exists only on the Page.
- Secrets: the disclosure names the whole conversation; the dialog never
  silently narrows what is sent. The route's payload is validated by the
  receiving service and by the package reader before anything is stored.

## 8. Testing and acceptance

Tests in `packages/aishell-share/tests` cover preview rendering, truncation
bounds (`message-not-found`, `turn-not-complete`), package round-trip and
validation, the import state machine, workspace-directory handling and abort
behaviour. Acceptance: importing a package then reopening it through the
ordinary resume path lists and continues the conversation; cancelling before
`append` leaves no file.

## 9. Extension points

- A new kind in the `share` family needs no second claimant: `readShareId`
  reads `kind/id` and the family grows by kind, not by arity.
- A second share service is a configuration (`serviceOrigin`) change, not a
  code change.
