/**
 * aishell credentials host plugin.
 *
 * Owns Huawei Cloud AK/SK end to end: the browser half POSTs them to an
 * authenticated Host route, this half verifies them against Huawei Cloud IAM,
 * and only a verified set reaches the credential store (OS keyring with
 * memory fallback). Secrets never enter the settings document, so the profile
 * carries no plaintext at any point and the write path never touches the HMR
 * transaction that settings edits run inside.
 *
 * The route is registered through `ctx.connection.fetch`, the framework's
 * authenticated browser↔Host channel. Only the non-secret presence flag
 * `credentialsStored` and the verified account name `accessKeyIdHint` reach
 * the settings document, where the browser half reads them for the composer
 * chip and the settings section.
 *
 * This plugin owns credential management; `aishell-llm` only consumes the
 * stored credentials.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the ctx.connection merge (the authenticated fetch registry).
import type {} from '@deepseek-ai/dsh-client-connection'
// Type-only: pulls the ctx.settings merge (SettingsForms) and the Fiber.entry
// merge (the Loader row whose id is this entry's settings namespace).
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { createCredentialsStore, type CredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { sign } from '@huaweidevtools/aishell-dsh-credentials-store/signer'
import {
  createCredentialReconciler,
  type RecordStatus,
  type StatusOp,
} from './reconcile.ts'

/** Plugin config — non-secret status the browser half reads. */
export interface Config {
  /** Presence flag the browser half reads; true once credentials reached the store. */
  credentialsStored: Volatile<boolean>
  /** Account name the Host's IAM verification wrote; the composer hint chip reads it. */
  accessKeyIdHint: Volatile<string>
  /** Readable verification failure the client form displays; set when the IAM check rejects. */
  lastError: Volatile<string>
  /**
   * Session waiting for credentials, or `''` when none is.
   *
   * The session id rather than a boolean because the browser needs both facts
   * and they arrive together: "show the form" and "show it in this
   * conversation". `conversation.composer` is session-scoped, so a form without
   * a session has nowhere to render. Empty string rather than `undefined` so
   * the setting stays one string type across the wire.
   */
  credentialRequestSession: Volatile<string>
}

/**
 * Settings schema for this entry. Secrets are deliberately absent: they travel
 * over the credential route into the credential store, never through a
 * settings document.
 */
export const Config = z.object({
  credentialsStored: z.boolean().default(false).volatile(),
  accessKeyIdHint: z.string().default('').volatile(),
  lastError: z.string().default('').volatile(),
  credentialRequestSession: z.string().default('').volatile(),
})

/** Credential store account names for Huawei Cloud credentials. */
const AK_ACCOUNT = 'HW_ACCESS_KEY'
const SK_ACCOUNT = 'HW_SECRET_KEY'
const TOKEN_ACCOUNT = 'HW_SECURITY_TOKEN'

/**
 * What the credential form collects, as the asking package expects it back.
 *
 * Declared here rather than imported from `aishell-ops-deploy`: the two
 * packages communicate over a Cordis event, not an import (see the event
 * declaration below), and the form has no business depending on the MCP
 * plugin's types. The shape is the contract; both sides state it.
 *
 * No region: the credential store holds none, and the region belongs to
 * whoever is calling. The asking package adds its own when the answer reaches
 * it.
 */
interface SuppliedCredentials {
  readonly ak: string
  readonly sk: string
  /** Present only for STS credentials. */
  readonly securityToken?: string
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The MCP server asked for credentials and the store has none: show the
     * form, and call `settle` when the person is done.
     *
     * Declared (not imported) on both sides because it is the whole interface
     * between the credentials UI and the MCP plugin — the same shape the
     * permission switch's route uses, one step less direct.
     *
     * @mode emit
     */
    'aishell/credential-request'(request: {
      readonly settle: (credentials: SuppliedCredentials | undefined) => void
      readonly signal: AbortSignal | undefined
      readonly sessionId: string | undefined
    }): void
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The stored Huawei Cloud credentials changed — a verified save, or a
     * clear. Emitted because `loader/volatile-update` is dispatched to the
     * owning fiber only, so a plugin that *consumes* credentials (rather than
     * owning the settings that describe them) has no other way to hear about a
     * rotation.
     *
     * Listeners read the credential store themselves; this event carries no
     * value, so a secret can never ride on it.
     *
     * @mode emit
     */
    'aishell/credentials-updated'(): void
  }
}

/** IAM endpoint host. */
const IAM_HOST = 'iam.myhuaweicloud.com'

/** Route the browser half reads status from and saves credentials to. */
const CREDENTIALS_PATH = '/api/aishell/credentials'
/** Route the browser half clears credentials through (fetch routes have no DELETE). */
const CLEAR_PATH = '/api/aishell/credentials/clear'

/**
 * Route the browser calls to decline the credential form.
 *
 * Separate from `clear`: clearing removes stored credentials, while this ends a
 * request without touching the store — a person who already has credentials for
 * something else, or who would rather fill them in later, must be able to
 * say "not now" without wiping anything.
 */
const DISMISS_PATH = '/api/aishell/credentials/dismiss'

/** Largest credential body accepted; a real payload is well under 1 KiB. */
const MAX_BODY_BYTES = 8 * 1024

/** Verification outcome carried back to the browser. */
interface SaveResult {
  readonly ok: boolean
  /** Verified account (domain) name; present only on success. */
  readonly accountName?: string
  /** User-readable failure; present only on rejection. */
  readonly error?: string
}

/**
 * Verify credentials against Huawei Cloud IAM and return the account name.
 *
 * Calls `GET https://iam.myhuaweicloud.com/v3/auth/domains` signed with the
 * AK/SK (and SecurityToken if present — STS temporary credentials carry the
 * same full IAM scope as the permanent credential that minted them). A 200
 * proves the credentials are valid and returns the domain (account) name;
 * a 401/403 rejects them.
 *
 * @returns the account name (domain name).
 * @throws Error with a user-readable message when verification fails.
 */
async function verifyCredentials(ak: string, sk: string, securityToken?: string): Promise<string> {
  const path = '/v3/auth/domains'
  const signed = sign('GET', IAM_HOST, path, {}, '', { ak, sk, ...(securityToken ? { securityToken } : {}) })
  const resp = await fetch(`https://${IAM_HOST}${path}`, { headers: { ...signed } })
  if (resp.status === 401) {
    throw new Error('Credential verification failed: Huawei Cloud returned 401. Check the Access Key, Secret Key, and Security Token.')
  }
  if (resp.status === 403) {
    throw new Error('Credential verification failed: this credential cannot read IAM (403).')
  }
  if (!resp.ok) {
    throw new Error(`Credential verification failed: Huawei Cloud returned ${resp.status}.`)
  }
  const body = await resp.json() as { domains?: Array<{ name?: string }> }
  const name = body.domains?.[0]?.name
  if (!name) {
    throw new Error('Credential verified, but Huawei Cloud returned no account name.')
  }
  return name
}

/** One JSON error response the browser half renders verbatim. */
function jsonError(status: number, message: string): Response {
  return Response.json({ ok: false, error: message }, { status })
}

/** Read a bounded JSON object body, or throw a user-readable message. */
async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) throw new Error('Request body too large.')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Request body is not valid JSON.')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object.')
  }
  return parsed as Record<string, unknown>
}

/** Narrow one optional string field; absent and empty both read as undefined. */
function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Collaborators the credential routes run against; injected so they are testable. */
export interface CredentialRoutesDeps {
  /** Durable credential store the verified set is transferred into. */
  readonly store: CredentialsStore
  /** Verifies AK/SK (and optional token) against Huawei Cloud IAM; resolves the account name. */
  readonly verify: (ak: string, sk: string, token?: string) => Promise<string>
  /** Records the non-secret status the browser half reads. */
  readonly recordStatus: (ops: Parameters<Context['settings']['mutate']>[1]) => void
  /** Reads the cached account-name hint for the status response. */
  readonly hint: () => string
  /**
   * Announces that the stored credentials changed, so consumers that hold a
   * snapshot of them (the MCP subprocess env) can rebuild. Called only after
   * the store actually changed — a rejected save stores nothing and stays silent.
   */
  readonly notifyChanged: () => void
}

/**
 * The three credential routes, bound to their collaborators.
 *
 * Returned as plain `(request) => Promise<Response>` handlers so a test can
 * drive them with a real `Request` and assert on the `Response` alone — the
 * behavior worth pinning is that a rejected credential stores nothing and that
 * no response ever carries a secret.
 */
export function createCredentialRoutes(deps: CredentialRoutesDeps): {
  get: () => Promise<Response>
  save: (request: Request) => Promise<Response>
  clear: () => Promise<Response>
} {
  const { store, verify, recordStatus, hint, notifyChanged } = deps

  return {
    // Status only. This view has no slot a secret could ride in.
    get: (): Promise<Response> => Promise.resolve(Response.json(
      {
        configured: Boolean(store.get(AK_ACCOUNT) && store.get(SK_ACCOUNT)),
        accountName: hint(),
      },
      { headers: { 'cache-control': 'no-store' } },
    )),

    // Verify against IAM, and only then transfer into the credential store.
    // A rejected set stores nothing and leaves the keyring untouched.
    save: async (request: Request): Promise<Response> => {
      let body: Record<string, unknown>
      try {
        body = await readJsonBody(request)
      } catch (error) {
        return jsonError(400, error instanceof Error ? error.message : String(error))
      }
      const ak = optionalString(body.accessKeyId)
      const sk = optionalString(body.secretAccessKey)
      const token = optionalString(body.securityToken)
      if (!ak || !sk) return jsonError(400, 'Access Key and Secret Key are both required.')

      let accountName: string
      try {
        accountName = await verify(ak, sk, token)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        recordStatus([{ op: 'set', path: ['lastError'], value: message }])
        return Response.json({ ok: false, error: message } satisfies SaveResult, { status: 422 })
      }

      try {
        // The complete set is written together, so a rotation can never leave
        // one half of a previous credential pair behind.
        store.delete(AK_ACCOUNT)
        store.delete(SK_ACCOUNT)
        store.delete(TOKEN_ACCOUNT)
        store.set(AK_ACCOUNT, ak)
        store.set(SK_ACCOUNT, sk)
        // A save without a token removes a previously stored one.
        if (token) store.set(TOKEN_ACCOUNT, token)
      } catch (error) {
        const message = `Credential verified, but storing it failed: ${error instanceof Error ? error.message : String(error)}`
        recordStatus([{ op: 'set', path: ['lastError'], value: message }])
        return jsonError(500, message)
      }

      recordStatus([
        { op: 'set', path: ['credentialsStored'], value: true },
        { op: 'set', path: ['accessKeyIdHint'], value: accountName },
        { op: 'unset', path: ['lastError'] },
      ])
      notifyChanged()
      return Response.json({ ok: true, accountName } satisfies SaveResult)
    },

    // Fetch routes have no DELETE, so clearing is a POST.
    clear: (): Promise<Response> => {
      store.delete(AK_ACCOUNT)
      store.delete(SK_ACCOUNT)
      store.delete(TOKEN_ACCOUNT)
      recordStatus([
        { op: 'set', path: ['credentialsStored'], value: false },
        { op: 'unset', path: ['accessKeyIdHint'] },
        { op: 'unset', path: ['lastError'] },
      ])
      notifyChanged()
      return Promise.resolve(Response.json({ ok: true } satisfies SaveResult))
    },
  }
}

export const name = 'aishell-client-credentials'
export const inject = ['settings', 'connection']

export function apply(ctx: Context, config: Config): void {
  const store: CredentialsStore = createCredentialsStore()
  // Settings namespace of this entry is the Loader row id; absent when mounted
  // without the Loader, where there is no profile document to record status in.
  const ns = ctx.fiber.entry?.options.id

  // Memory mirror of the status this plugin last recorded.
  //
  // `recordStatus` writes through `ctx.settings.mutate`, which persists into
  // the profile patch and flows back into this plugin's volatile config via
  // the loader's `_commitVolatile` (see docs/memory.md §3.2). The mirror is
  // kept anyway for two reasons the config path does not cover:
  //   1. `mutate` is async; `config.accessKeyIdHint.get()` only reflects a
  //      write after `_commitVolatile` runs. The GET route reads the mirror so
  //      `accountName` is correct the instant `recordStatus` returned.
  //   2. When this entry is mounted without a Loader row (`ns === undefined`),
  //      `recordStatus` is a no-op — the mirror is then the only readback the
  //      GET route has.
  //
  // The mirror must track what the *document* holds, not what was last
  // requested: `readStored`/`readHint` are the reconciler's baseline for
  // "already recorded, nothing to send", so a mirror that advanced past a
  // failed write would make reconcile believe the status was recorded and stop
  // retrying it — leaving the browser reading the untouched document (it reads
  // `configForms`, not this mirror) while every server-side reader sees the new
  // value. The catch below therefore puts the mirror back.
  let recordedStored = config.credentialsStored.get() === true
  let recordedHint: string | null = config.accessKeyIdHint.get() || null

  /** Apply one batch of ops to the mirror. */
  const mirrorOps = (ops: readonly StatusOp[]): void => {
    for (const op of ops) {
      if (op.path[0] === 'credentialsStored') {
        recordedStored = op.op === 'set' && op.value === true
      } else if (op.path[0] === 'accessKeyIdHint') {
        recordedHint = op.op === 'set' && typeof op.value === 'string' && op.value.length > 0
          ? op.value
          : null
      }
    }
  }

  /** Record the non-secret status the browser half reads; a refused write is rolled back. */
  const recordStatus: RecordStatus = (ops) => {
    // No Loader row: there is no document to write, so the mirror is the whole
    // state and nothing can fail — reason (2) above.
    if (ns === undefined) {
      mirrorOps(ops)
      return
    }
    const before = { stored: recordedStored, hint: recordedHint }
    // Applied before the write so the GET route answers with the new value
    // without waiting for `_commitVolatile` — reason (1) above.
    mirrorOps(ops)
    const after = { stored: recordedStored, hint: recordedHint }
    void ctx.settings.mutate(ns, ops).catch((error: unknown) => {
      // The refused write only logs, but the mirror must not keep the value the
      // document never received. Revert only when the mirror still holds what
      // this call wrote: a later write that has since moved it owns the current
      // value, and its own outcome decides.
      if (recordedStored === after.stored && recordedHint === after.hint) {
        recordedStored = before.stored
        recordedHint = before.hint
      }
      ctx.logger.warn(error)
    })
  }

  const routes = createCredentialRoutes({
    store,
    verify: verifyCredentials,
    recordStatus,
    // Read the mirror, not config: the mirror is updated synchronously inside
    // `recordStatus`, so the GET route answers with the value just written
    // even before `_commitVolatile` flows it back into config.
    hint: () => recordedHint ?? '',
    notifyChanged: () => { ctx.emit('aishell/credentials-updated') },
  })

  // Re-derives `credentialsStored` and `accessKeyIdHint` from the store: on
  // boot, on a timer, and on every GET. Replaces the old one-shot else-if boot
  // check, which could not see credentials written after boot and never
  // reached its verify branch on the boot where `credentialsStored` flipped.
  const reconciler = createCredentialReconciler({
    store,
    verify: verifyCredentials,
    recordStatus,
    readStored: () => recordedStored,
    readHint: () => recordedHint,
    accounts: { accessKey: AK_ACCOUNT, secretKey: SK_ACCOUNT, securityToken: TOKEN_ACCOUNT },
  })

  // ── The credential form ──────────────────────────────────────────────────
  //
  // ops-deploy emits `aishell/credential-request` when the MCP server asks for
  // credentials and the store has none. We show the form (by pushing the
  // pending flag the browser half renders from) and settle the prompt when the
  // person is done — including when they cancel, which must not leave the tool
  // call waiting forever.
  //
  // The settle callback is kept here rather than passed through the settings
  // document: a function cannot ride a settings write, and the browser half has
  // no need for it — it answers over the ordinary credential route, and this
  // listener is what turns that answer into the tool call's result.
  let settlePrompt: ((credentials: SuppliedCredentials | undefined) => void) | undefined

  /**
   * End the open form, if any: clear the flag the browser renders from and
   * hand the credential back to the waiting call.
   */
  const settleCredentialForm = (credentials: SuppliedCredentials | undefined): void => {
    const settle = settlePrompt
    settlePrompt = undefined
    recordStatus([{ op: 'set', path: ['credentialRequestSession'], value: '' }])
    settle?.(credentials)
  }

  ctx.effect(() => ctx.on('aishell/credential-request', (request) => {
    // Supersede any form already up: the newest request is the live call, and
    // the older one has already been released by its own signal.
    settlePrompt?.(undefined)
    settlePrompt = request.settle
    recordStatus([
      { op: 'set', path: ['credentialRequestSession'], value: request.sessionId ?? '' },
    ])

    // A cancelled call takes the form down with it.
    request.signal?.addEventListener('abort', () => {
      if (settlePrompt === request.settle) settleCredentialForm(undefined)
    }, { once: true })
  }), 'aishell-credentials: credential form requests')

  // Resume the waiting call once the person has stored credentials. The form
  // answers over the ordinary credential route, which saves to the keyring and
  // then announces the change — so this is where the tool call learns there is
  // now something to sign with.
  //
  // No region travels here: this package stores none, and the prompt adds its
  // own on the way back to the tool call.
  ctx.effect(() => ctx.on('aishell/credentials-updated', () => {
    if (settlePrompt === undefined) return
    const ak = store.get(AK_ACCOUNT)
    const sk = store.get(SK_ACCOUNT)
    if (!ak || !sk) return
    const securityToken = store.get(TOKEN_ACCOUNT)
    settleCredentialForm({
      ak,
      sk,
      ...(securityToken === undefined ? {} : { securityToken }),
    })
  }), 'aishell-credentials: resume the waiting call')

  // One registration per path: the route registry keys on the path and holds a
  // method set, so GET and POST on the same path must share one entry. The GET
  // arm also reconciles: a browser or operator checking status hands the
  // reconciler a chance to pick up a store change the timer has not ticked on
  // yet, so the answer is never stale by more than the call's own latency.
  ctx.effect(() => ctx.connection.fetch.register({
    path: CREDENTIALS_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request: Request): Promise<Response> => (
      request.method === 'GET' ? (reconciler.reconcile(), routes.get()) : routes.save(request)
    ),
  }), 'aishell-credentials: credentials route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: CLEAR_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    // The clear route wipes the store; the reconciler's verify baseline must be
    // dropped too, so an in-flight verification whose `.then` lands after the
    // clear is fenced out (it re-checks the store, and the baseline no longer
    // matches the cleared material).
    fetch: () => { reconciler.resetVerifyBaseline(); return routes.clear() },
  }), 'aishell-credentials: clear route')

  // The person declined to enter credentials. Fail the blocked call now rather
  // than leaving it waiting for an answer that is not coming.
  ctx.effect(() => ctx.connection.fetch.register({
    path: DISMISS_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: () => {
      settleCredentialForm(undefined)
      return Promise.resolve(Response.json({ ok: true }))
    },
  }), 'aishell-credentials: dismiss route')

  // Re-derive the status from the store now (boot) and on a timer, so a
  // credential written after boot — the env's `sync-hw-creds` writes the
  // keyring every minute, and the first write can land after this plugin
  // started — surfaces in the UI within the next tick, without a restart.
  //
  // Steady state costs three keyring reads per tick (AK, SK, and the token),
  // measured at ~40ms on a Linux KWallet host — not the microseconds a
  // "kernel syscall" figure would suggest, because `KeyringBackend` builds a
  // fresh `Entry` per call and that construction dominates the read (~13ms vs
  // ~2ms). It is a synchronous API, so the tick blocks the event loop.
  // ~40ms every 30s is ~0.1% of wall clock and well worth the staleness it
  // removes, but it is not free: raising this frequency is not a cheap knob.
  reconciler.reconcile()
  const reconcileTimer = setInterval(reconciler.reconcile, 30_000)
  ctx.effect(() => () => clearInterval(reconcileTimer),
    'aishell-credentials: status reconcile timer')

  // The browser half renders the credential form; suppress the auto-generated
  // settings page (the namespace must still exist for the status fields the
  // form and the chips read).
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber))
}
