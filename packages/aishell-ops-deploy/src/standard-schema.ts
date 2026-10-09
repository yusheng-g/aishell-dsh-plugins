/**
 * The subset of the Standard Schema interface the MCP SDK consumes.
 *
 * The SDK accepts any Standard Schema for a custom method's params and result
 * ("Supports Zod v4, Valibot, ArkType, and other Standard Schema
 * implementations"), which needs nothing more than a `~standard.validate`
 * function. This package has no zod dependency, and adding one to describe a
 * couple of enums and booleans is not worth the install, so each bridge module
 * writes its own validator against this interface.
 *
 * Extracted when a second bridge (`credential.ts`) needed it: two private
 * copies of the same shape is how the two drift apart.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/standard-schema
 */

/** One issue from a Standard Schema validation. */
export interface StandardIssue {
  readonly message: string
}

/** The subset of the Standard Schema interface the SDK consumes. */
export interface StandardSchema<Output> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) =>
      | { readonly value: Output }
      | { readonly issues: readonly StandardIssue[] }
  }
}
