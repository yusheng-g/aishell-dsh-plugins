/**
 * Browser-half entry: registers the AI Shell credentials section into the
 * web Settings page, plus the account hint chip under the composer.
 *
 * Secrets never travel through the settings document. The section POSTs the
 * plaintext to the Host's authenticated credential route
 * (`api/aishell/credentials`), where it is verified against Huawei Cloud IAM
 * and transferred into the credential store; the route answers with the
 * verdict in the same round trip. Only the non-secret presence flag and the
 * verified account name come back through `ctx.configForms`, which the section
 * and the composer chip read.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section'
// entry) and ctx.configForms.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Conversation slot contracts ('conversation.composer.dock').
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AishellCredentialsSection } from './AishellCredentialsSection.tsx'
import type { AishellCredentialsInjected, CredentialStatus, SaveVerdict } from './AishellCredentialsSection.tsx'
import { AishellAccountHint, type AishellAccountHintInjected } from './AishellAccountHint.tsx'
import { AishellHeroChip, type AishellHeroChipInjected } from './AishellHeroChip.tsx'
import { NS, zh, en } from './locales.ts'

/** Non-secret status fields of the Host entry this page reads. */
interface AishellSettings {
  readonly credentialsStored?: boolean
  readonly accessKeyIdHint?: string
  readonly lastError?: string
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
 * POST one JSON body to a Host credential route and read back its verdict.
 * A non-JSON or unreadable body is reported as a transport failure rather than
 * thrown, so the form shows a message instead of an unhandled rejection.
 */
async function postJson(route: string, body?: unknown): Promise<SaveVerdict> {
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
    return { ok: false, error: `无法连接宿主凭据服务：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** Required services. */
export const inject = ['slots', 'locale', 'configForms']

export function apply(ctx: ClientContext): void {
  // Register the `aishell` locale namespace so the dock chip gets a typed `t`.
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'aishell-credentials: dictionaries')
  const t = ctx.locale.bind(NS)

  const form = ctx.configForms.get<AishellSettings>(AISHELL_CREDENTIALS_NS)
  // Presence + verdict the section and the hint chip report: the Host-written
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

  ctx.effect(() => ctx.configForms.whileServed([AISHELL_CREDENTIALS_NS], () =>
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'aishell',
      order: 50,
      label: () => 'AI Shell',
      // The section formats every string through the `aishell` dictionary.
      // Declaring the namespace here is what hands it the `t` seat — without
      // it the component falls back to whatever strings its JSX carries.
      locale: NS,
      inject: (): AishellCredentialsInjected => ({
        hooks: { credentials: status },
        t,
        save: (accessKeyId, secretAccessKey, securityToken) => postJson(
          CREDENTIALS_ROUTE,
          {
            accessKeyId,
            secretAccessKey,
            ...(securityToken === undefined ? {} : { securityToken }),
          },
        ),
        clear: () => postJson(CLEAR_ROUTE),
      }),
    }, AishellCredentialsSection))), 'aishell-credentials: settings section')

  // Account hint chip under the composer — shows the account name the Host's
  // IAM verification wrote so the user sees which account their chat is signed
  // as without opening Settings; the unconfigured prompt takes its place when
  // no credentials are stored.
  ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'aishell-account',
      order: 30,
      locale: NS,
      inject: (): AishellAccountHintInjected => ({ hooks: { credentials: status }, t }),
    }, AishellAccountHint)), 'aishell-credentials: account hint chip')

  // New-Session counterpart. The composer dock above does not render until a
  // session exists — DSH guards that slot with `variant === "composer" &&
  // sessionId !== undefined` — so a blank session showed neither the account
  // nor the mode. This slot sits in the hero row beside the workspace picker
  // and the agent-preset control, which is the row of New-Session settings.
  ctx.effect(() => ctx.slots.inject('conversation.hero.workspace', () => {
    const dispose = ctx.slots.register({
      name: 'conversation.hero.workspace',
      // A `single` slot renders its LOWEST-priority entry, and the default is
      // 0 — so a positive priority silently loses to whatever holds the slot,
      // and this component is registered but never rendered (its `inject`
      // callback never runs). Negative wins, which is the same trick
      // aishell-brand uses to shadow the official brand mark. `id`/`order`
      // also do not apply here: those belong to the multi-entry slots this
      // plugin's other two registrations use.
      priority: -1,
      locale: NS,
      inject: (): AishellHeroChipInjected => ({ hooks: { credentials: status } }),
    }, AishellHeroChip)
    return dispose
  }), 'aishell-credentials: hero account chip')
}
