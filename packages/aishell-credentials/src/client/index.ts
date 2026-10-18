/**
 * Browser-half entry: the credential form, plus the account hint chips.
 *
 * Secrets never travel through the settings document. The form POSTs the
 * plaintext to the Host's authenticated credential route
 * (`api/aishell/credentials`), where it is verified against Huawei Cloud IAM
 * and transferred into the credential store; the route answers with the
 * verdict in the same round trip. Only the non-secret presence flag and the
 * verified account name come back through `ctx.configForms`, which the chips
 * and the form read.
 *
 * There is no Settings section any more: the form is the one credential
 * surface, opened either by a chip click (the visibility state machine's
 * manual posture) or by an MCP call blocked on credentials (the Host-mirrored
 * posture). Both render the same component in `conversation.composer`.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls ctx.configForms.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Conversation slot contracts ('conversation.composer.dock'
// and 'conversation.input.dock').
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the ctx.uiSession merge (the pending-interaction registry the
// composer chain selects from) and its SessionPendingInteractionMap.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { CredentialStatus, SaveVerdict } from './credential-status.ts'
import { AishellAccountHint, type AishellAccountHintInjected } from './AishellAccountHint.tsx'
import { AishellHeroChip, type AishellHeroChipInjected } from './AishellHeroChip.tsx'
import { CredentialRequestForm, type CredentialRequestFormInjected } from './CredentialRequestForm.tsx'
import { DISMISS_ROUTE, isCredentialForm } from './CredentialFormInteraction.ts'
import { createCredentialFormVisibility } from './credential-form-visibility.ts'
import { installChipStyles } from './huawei-mark.ts'
import { NS, zh, en, type AishellLocaleKey } from './locales.ts'

/** Non-secret status fields of the Host entry this page reads. */
interface AishellSettings {
  readonly credentialsStored?: boolean
  readonly accessKeyIdHint?: string
  readonly lastError?: string
  /** Session waiting for credentials, or `''` when none is. See the Host half. */
  readonly credentialRequestSession?: string
}

/** Host entry id (= settings namespace) this page reads status from. */
const AISHELL_CREDENTIALS_NS = 'aishell-client-credentials'

/**
 * Host credential route, written document-relative: the served index carries
 * `<base href="./">`, so the leading slash is stripped and the request lands on
 * the same origin that served the page — which is what carries the browser
 * session cookie the route's authentication fence requires.
 */
const CREDENTIALS_ROUTE = 'api/aishell/credentials'
/** Clear route; the Host's fetch registry has no DELETE, so clearing is a POST. */
const CLEAR_ROUTE = 'api/aishell/credentials/clear'
/**
 * The MCP server's own credential store, cleared through the ops-deploy
 * plugin's route.
 *
 * Clearing is a two-store operation: this plugin's store (CLEAR_ROUTE) and the
 * MCP server's, which keeps its own copy scoped to this client. Only the first
 * existed until the scope work made the second reachable, and the half-cleared
 * state it left — the chip showing "no credentials" while cloud calls still
 * worked — is the bug this fixes.
 *
 * An absolute host route owned by another package, reached the same way the
 * permission-mode route already is: by URL, not by import.
 */
const SERVER_CREDENTIALS_ROUTE = 'api/aishell/credentials/reset'

/**
 * POST one JSON body to a Host credential route and read back its verdict.
 * A non-JSON or unreadable body is reported as a transport failure rather than
 * thrown, so the form shows a message instead of an unhandled rejection.
 *
 * @param t - the form's translator; the failure copy is user-visible, so it
 *            follows the active locale like every other string in the form.
 */
async function postJson(route: string, t: (key: AishellLocaleKey) => string, body?: unknown): Promise<SaveVerdict> {
  try {
    const response = await fetch(route, {
      method: 'POST',
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const verdict = await response.json() as SaveVerdict
    return verdict
  } catch (error) {
    return { ok: false, error: t('error.unreachable') + (error instanceof Error ? error.message : String(error)) }
  }
}

/**
 * Store one credential through the Host route.
 *
 * Both ways the form comes up — a chip click and a blocked MCP call — go
 * through this, so there is exactly one body shape for the credential route.
 *
 * An absent SecurityToken is omitted rather than sent empty: the Host reads an
 * empty string as absent anyway, so sending it would only make the wire shape
 * depend on which form was used.
 */
function saveCredential(
  t: (key: AishellLocaleKey) => string,
  accessKeyId: string,
  secretAccessKey: string,
  securityToken?: string,
): Promise<SaveVerdict> {
  return postJson(CREDENTIALS_ROUTE, t, {
    accessKeyId,
    secretAccessKey,
    ...(securityToken === undefined ? {} : { securityToken }),
  })
}

/**
 * Clear both credential stores, reporting the first failure.
 *
 * The order matters: this plugin's store goes first, because it is the one
 * whose absence *stops* the chat from authenticating. A failure there leaves
 * both stores intact (nothing cleared, nothing to misreport). A failure on the
 * second leaves a state the user can still act on — no credentials locally, a
 * server copy that a second attempt or a server restart will clear — which is
 * why the message names which half failed rather than saying "clear failed".
 *
 * The second store is best-effort by design: if the MCP server is unreachable
 * or older than `credential/reset`, the local clear has already succeeded and
 * saying so is more accurate than reporting the whole action as failed.
 *
 * @param t - the form's translator; the failure copy is user-visible.
 */
async function clearBothStores(t: (key: AishellLocaleKey, params?: Record<string, unknown>) => string): Promise<SaveVerdict> {
  const local = await postJson(CLEAR_ROUTE, t)
  if (!local.ok) return local

  try {
    const response = await fetch(SERVER_CREDENTIALS_ROUTE, { method: 'POST' })
    if (!response.ok) {
      const body = await response.json() as { error?: unknown }
      return {
        ok: false,
        error: typeof body.error === 'string'
          ? body.error
          : t('error.clear.serverFailed', { status: String(response.status) }),
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: t('error.clear.serverUnreachable') +
        (error instanceof Error ? error.message : String(error)),
    }
  }
  return { ok: true }
}

/** Required services. */
export const inject = ['slots', 'locale', 'configForms', 'uiSession']

export function apply(ctx: ClientContext): void {
  // Register the `aishell` locale namespace so the chips and the form get a
  // typed `t`.
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'aishell-credentials: dictionaries')
  const t = ctx.locale.bind(NS)

  // The chips' shared hover/focus sheet. Installed here rather than by either
  // component: both carry the same CHIP_CLASS, so one sheet serves both and a
  // per-component installer would contend for the same dedupe key. Owning it
  // on this fiber is also what makes a reload pick up an edited rule.
  installChipStyles(ctx)

  const form = ctx.configForms.get<AishellSettings>(AISHELL_CREDENTIALS_NS)
  // Presence + verdict the form and the chips report: the Host-written
  // non-secret fields. Secrets never appear here — they live in the credential
  // store, which the browser half has no route to read.
  const status = createSnapshotStore<CredentialStatus>({
    hasAccessKey: false,
    hasSecretKey: false,
    hasSecurityToken: false,
    accessKeyIdHint: '',
    lastError: '',
  })
  const derive = (): void => {
    const value = form.getSnapshot().value
    const stored = value?.credentialsStored === true
    status.set({
      hasAccessKey: stored,
      hasSecretKey: stored,
      hasSecurityToken: stored,
      accessKeyIdHint: value?.accessKeyIdHint ?? '',
      lastError: value?.lastError ?? '',
    })
  }
  ctx.effect(() => form.subscribe(derive), 'aishell-credentials: credential presence')
  derive()

  // Publish (and withdraw) the pending interaction the chain selects on. The
  // decision lives in `CredentialFormVisibility`, which is unit-tested: a
  // missed withdrawal leaves the form on screen with nothing throwing.
  const publishCredentialForm = ctx.uiSession.registerPendingInteraction(() => 0)
  const visibility = createCredentialFormVisibility(
    (interaction) => publishCredentialForm(interaction, () => Promise.resolve()),
  )

  // The Host pushes the waiting session id through the settings document —
  // the push channel this package already has — and the state machine turns
  // it into the interaction the composer renders from, alongside the chips'
  // manual open/close.
  const syncCredentialForm = (): void => {
    visibility.sync(form.getSnapshot().value?.credentialRequestSession ?? '')
  }
  ctx.effect(() => form.subscribe(syncCredentialForm), 'aishell-credentials: credential form visibility')
  syncCredentialForm()
  ctx.effect(() => () => { visibility.dispose() }, 'aishell-credentials: credential form teardown')

  // Account hint chip under the composer — shows the account name the Host's
  // IAM verification wrote so the user sees which account their chat is signed
  // as; the unconfigured prompt takes its place when no credentials are
  // stored. Clicking it opens the credential form for THIS conversation (the
  // slot is session-scoped, and the chip's props carry the session id).
  ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'aishell-account',
      order: 30,
      locale: NS,
      inject: (sessionId: string): AishellAccountHintInjected => ({
        hooks: { credentials: status },
        t,
        // Opening for the chip's own session is what makes the takeover land
        // in the conversation the person is looking at; a no-op if a form is
        // already up (either door).
        openCredentialForm: () => { visibility.open(sessionId) },
      }),
    }, AishellAccountHint)), 'aishell-credentials: account hint chip')

  // New-Session counterpart. The composer dock above does not render until a
  // session exists — DSH guards that slot with `variant === "composer" &&
  // sessionId !== undefined` — so a blank session showed neither the account
  // nor the mode. The row below the picker and above the input card is
  // `conversation.input.dock`, a `list` slot: entries compose side by side
  // instead of competing for one seat, so it cannot collide with an occupant
  // however the base evolves.
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => {
    const dispose = ctx.slots.register({
      name: 'conversation.input.dock',
      // A `list` slot, unlike the hero row's `single` seats: `id` + `order`
      // place this entry among the others (the TodoPanel precedent sits at
      // order 0) instead of competing for the seat — no priority shadowing,
      // no occupant to displace. `order: 10` sorts after the todo panel.
      id: 'aishell-hero',
      order: 10,
      locale: NS,
      inject: (sessionId: string): AishellHeroChipInjected => ({
        hooks: { credentials: status },
        // Same affordance as the composer chip: the form opens in this blank
        // session, whose composer the chain takes over exactly as it does
        // mid-conversation.
        openCredentialForm: () => { visibility.open(sessionId) },
      }),
    }, AishellHeroChip)
    return dispose
  }), 'aishell-credentials: hero account chip')

  // The credential form — the one surface where credentials are entered.
  //
  // A `chain` slot: `select` is a pure function, and the first entry to return
  // non-null becomes the composer. Returning the pending interaction only when
  // one is up is what makes this a takeover rather than an always-on panel —
  // the ordinary composer renders the rest of the time. This is the same
  // mechanism the approval panel and the question composer use. It works on
  // the New-Session hero page too: startup restores (or creates) a blank
  // session for the current workspace, so the hero page carries a sessionId
  // and the chain runs — the chain only falls back when NO session is
  // selected at all, a state the app reaches only with no workspace and no
  // session, where the hero chip does not render either (its dock renders
  // only with a live input zone), so no chip exists that could click into
  // that fallback.
  ctx.effect(() => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer',
    select: ({ pendingInteraction }) =>
      isCredentialForm(pendingInteraction) ? pendingInteraction : null,
    locale: NS,
    inject: (): CredentialRequestFormInjected => ({
      hooks: { credentials: status },
      save: (ak, sk, token) => saveCredential(t, ak, sk, token),
      clear: () => clearBothStores(t),
      // Settling without credentials: tell the Host, which clears the pending
      // flag and fails the blocked call with a readable message. Ending it here
      // would leave the tool call waiting for an answer that will never come.
      // With no call waiting this is a safe no-op (the Host's settle only
      // clears fields), and the manual form never reaches it — the component
      // routes a manual cancel through closeManual instead.
      dismiss: () => { void fetch(DISMISS_ROUTE, { method: 'POST' }) },
      closeManual: () => { visibility.close() },
    }),
  }, CredentialRequestForm)), 'aishell-credentials: credential form')
}
