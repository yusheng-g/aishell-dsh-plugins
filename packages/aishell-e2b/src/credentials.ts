/**
 * Reading the operator's Huawei Cloud credentials for control-plane requests.
 *
 * The read is delegated to `credentials-store/accounts`, which is now the one
 * place the account names and the pairing rule live. Every plugin in this set
 * that signs with the same key pair goes through it — this module, the LLM
 * adapter, the credential form's Host route and the ops tools — so they cannot
 * disagree about which keyring entries are the credentials or about what
 * "half a pair" means.
 *
 * It used to say here that the literals were re-declared because
 * `aishell-credentials` kept them unexported and the other packages each had
 * their own copy. That was an accurate description of a real hazard, not a
 * reason to keep it: a divergence in these names would not fail a build, it
 * would surface as one plugin working and another reporting "not
 * authenticated" on a machine where the operator had stored exactly one pair.
 *
 * @module @huaweidevtools/aishell-dsh-e2b/credentials
 */

import { createCredentialsStore, type CredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store'
import type { SignCredentials } from '@huaweidevtools/aishell-dsh-credentials-store/signer'
import { readStoredPair } from '@huaweidevtools/aishell-dsh-credentials-store/accounts'

/**
 * Open a credential store.
 *
 * Takes no options: the service name is fixed in the store package, because a
 * per-plugin choice of namespace is how a writer and a reader end up looking at
 * different stores.
 */
export function openCredentialStore(): CredentialsStore {
  return createCredentialsStore()
}

/**
 * Read the current credentials.
 *
 * AK and SK are read as a pair: half a pair reads as no credentials rather
 * than an error, so a partially-configured machine gets the "authenticate
 * first" message instead of a signing failure with no remedy. The
 * SecurityToken is optional and is omitted from the object entirely when
 * absent — an empty string would sign as a third header the gateway then
 * rejects.
 *
 * Called per request, never captured: that is what makes a credential saved
 * from the credential form apply to the next call.
 *
 * @param store - the credential store to read.
 * @returns the credentials, or `undefined` when the pair is incomplete.
 */
export function readCredentials(store: CredentialsStore): SignCredentials | undefined {
  return readStoredPair(store)
}