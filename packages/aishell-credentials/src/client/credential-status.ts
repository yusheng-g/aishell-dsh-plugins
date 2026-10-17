/**
 * Credential vocabulary shared by the two forms that collect a credential.
 *
 * This module holds the parts of the credential UI that are not one component's
 * presentation: the presence descriptor the Host reports, the verdict its route
 * answers with, and the link to where a credential comes from.
 *
 * ## Why it exists
 *
 * Four modules need these, and every one of them used to reach into
 * `AishellCredentialsSection.tsx` for them — two chips and the composer form
 * importing from a component they do not render. That file is one surface's
 * presentation; a shared contract living there makes the dependency arrow point
 * the wrong way, and it means editing a component's imports to move a constant
 * neither component owns. Same reasoning as `huawei-mark.ts` and `open-settings.ts`:
 * the second consumer is when the shared part earns its own module.
 *
 * The paragraph that follows each is the contract the Host half implements; it
 * is stated here because this file is now where both sides read it.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/credential-status
 */

/** Credential presence descriptor (values never cross the wire). */
export interface CredentialStatus {
  readonly hasAccessKey: boolean
  readonly hasSecretKey: boolean
  readonly hasSecurityToken: boolean
  /**
   * Whether credentials reached the store, as the Host entry records it. Drives
   * the `has*` presence flags the Settings section's status dots read; the
   * account chips key on {@link accessKeyIdHint} instead (two states: verified
   * account name, or unconfigured).
   */
  readonly credentialsStored: boolean
  readonly accessKeyIdHint: string
  readonly lastError: string
}

/** Verdict the Host credential route returns for a save or clear. */
export interface SaveVerdict {
  readonly ok: boolean
  /** Verified account name; present only on success. */
  readonly accountName?: string
  /** User-readable failure; present only on rejection. */
  readonly error?: string
}

/**
 * Where a user obtains credentials.
 *
 * API Explorer's page for `CreateTemporaryAccessKeyByToken` — the operation
 * that mints a temporary AK/SK/security-token triple from an IAM token. Linked
 * from both forms because the alternative, a permanent access key created in
 * "My Credentials", has no expiry and cannot be scoped down; steering users to
 * the temporary kind is the point of showing this at all.
 *
 * Not fetched or validated at build time: it is a console URL whose content
 * changes independently of this plugin, and a stale check would be worse than
 * none.
 */
export const CREDENTIAL_URL =
  'https://console.huaweicloud.com/apiexplorer/#/openapi/IAM/doc?version=v3&api=CreateTemporaryAccessKeyByToken'
