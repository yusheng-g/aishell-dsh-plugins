/**
 * Shared error formatting for caught values crossing diagnostics and wire
 * errors. Pure — safe for both host and client bundles.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/error
 */

/**
 * Message text of one caught error, for diagnostics and wire errors.
 * @param error - any caught value.
 * @returns the `Error` message, or the string form of anything else.
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
