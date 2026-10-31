/**
 * Credentials for this plugin's tools.
 *
 * The AK/SK pair comes from the one store AI Shell has — the `aishell-dsh-plugins`
 * keyring the credential form writes — read through `readStoredPair`, the same
 * function `aishell-llm`, `aishell-e2b` and `aishell-credentials` use. There is
 * no adapter and no mirror here: a rotation in the form applies to the very
 * next tool call, and a clear means what it says.
 *
 * Two things the shared store deliberately does not know, and this module
 * supplies:
 *
 *   1. **The region.** Not a credential: a deployment choice the plugin config
 *      owns, applied to every signed call and to the terraform subprocess env.
 *   2. **The account identity.** The store holds secrets and nothing else, so
 *      `{account_id, name}` is resolved from IAM on demand and cached for this
 *      process.
 *
 * @module @huaweidevtools/aishell-dsh-deploy/credentials
 */

import type { CredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import { readStoredPair } from '@huaweidevtools/aishell-dsh-credentials-store/accounts'
import { verifyCredentials } from '@huaweidevtools/aishell-dsh-credentials-store/verify'

/**
 * One credential set, as the signing paths here take it.
 *
 * `region` rides alongside because every HuaweiCloud caller in this plugin
 * needs one and none may guess: the plugin config decides it, not the store.
 */
export interface Credentials {
  readonly ak: string
  readonly sk: string
  readonly region: string
  /** Present only for STS (temporary) credentials. */
  readonly securityToken?: string
}

/**
 * The account identity resolved from IAM.
 *
 * Diagnostics only — it names the account in the deployment snapshot and is
 * used as an RMS path parameter.
 */
export interface AccountIdentity {
  readonly account_id: string
  readonly account_name: string
}

/** How this module reaches the host: the plugin's store and its region. */
export interface CredentialSource {
  /** The plugin's credential store; read per call, never captured. */
  readonly store: CredentialsStore
  /** Region every signed request and terraform env carries. */
  readonly region: string
}

let source: CredentialSource | undefined

/**
 * Bind the credential source. Called once from the plugin's `apply()`.
 *
 * A module-level setter carries a real hazard worth naming: it is
 * process-wide, so two mounts of this plugin in one process would share the
 * last-configured reader. That cannot happen under DSH — a loader row mounts
 * once — and the alternative (threading a reader through 18 tool registrars)
 * would touch every file for a case that does not exist.
 *
 * @param next - the store and region this plugin was configured with.
 */
export function configureCredentials(next: CredentialSource): void {
  source = next
}

/** The bound source, or an error naming the wiring bug. */
function requireSource(): CredentialSource {
  if (source === undefined) {
    throw new Error(
      'aishell-deploy: credential source not configured — '
      + 'the plugin must call configureCredentials() during activation',
    )
  }
  return source
}

/**
 * Read the current credentials.
 *
 * @returns the pair with the configured region, or `undefined` when the AK/SK
 *   pair is incomplete.
 */
export function readStoredCredentials(): Credentials | undefined {
  const { store, region } = requireSource()
  const pair = readStoredPair(store)
  return pair === undefined ? undefined : { ...pair, region }
}

/**
 * Load credentials or fail with the remedy the model can act on.
 *
 * The message names the condition and stops: which control opens the credential
 * form is the UI's business, and a tool message naming a button would be a
 * second copy of that path to keep in step.
 *
 * @returns the credentials in hand.
 * @throws when nothing usable is stored.
 */
export async function loadCredentials(): Promise<Credentials> {
  const found = readStoredCredentials()
  if (found === undefined) {
    throw new Error('Not authenticated with Huawei Cloud IAM. Please authenticate, then retry.')
  }
  return found
}

/** Whether a complete AK/SK pair is stored. */
export function hasCredentials(): boolean {
  return readStoredCredentials() !== undefined
}

/**
 * The account identity, resolved from IAM and cached for this process.
 *
 * @see loadAccount for the contract.
 */
let cachedAccount: AccountIdentity | undefined

/**
 * Resolve and cache the account identity.
 *
 * Verification goes through the shared `verifyCredentials`, so "is this
 * account" is answered by the same call the credential form uses — no second
 * notion of validity.
 *
 * ## Why the failure is thrown rather than folded into `undefined`
 *
 * `undefined` used to cover both reasons verification can fail, and the two
 * call for opposite responses. A credential IAM *rejected* is the person's to
 * fix: re-authenticate. A credential IAM never saw — a timeout, DNS, a proxy —
 * is nobody's mistake, and telling the person to re-authenticate sends them to
 * re-enter a credential that was already correct.
 *
 * So the rejected case returns `undefined`, which is the "not authenticated"
 * condition callers already handle, and every other failure throws with IAM's
 * own words. A transient fault then surfaces as a transient fault.
 *
 * @returns the identity, or `undefined` when IAM rejected the credentials.
 *   Also `undefined` when none are stored.
 * @throws when IAM could not be reached, or answered something unusable — the
 *   distinction `status === 0` and a 5xx draw from a rejection.
 */
export async function loadAccount(): Promise<AccountIdentity | undefined> {
  if (cachedAccount !== undefined) return cachedAccount
  const credentials = readStoredCredentials()
  if (credentials === undefined) return undefined
  const result = await verifyCredentials(credentials, { region: credentials.region })
  if (!result.ok) {
    // A rejection is about the credential; anything else is about the call.
    // `status === 0` is the module's own marker for "never reached IAM", and a
    // 5xx is IAM failing rather than refusing.
    if (result.status === 0 || result.status >= 500) {
      throw new Error(`${result.message} The stored credentials were not rejected — retry.`)
    }
    return undefined
  }
  cachedAccount = {
    account_id: result.account.accountId,
    account_name: result.account.name,
  }
  return cachedAccount
}

/**
 * Drop the cached identity, so the next read resolves it again.
 *
 * Called when the stored credentials change: the account a deployment is
 * recorded under must follow the credentials in hand, not the ones this
 * process started with.
 */
export function forgetAccount(): void {
  cachedAccount = undefined
}