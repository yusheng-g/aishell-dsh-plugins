/**
 * The aishell provider's display name, shared by both plugin halves.
 *
 * The Host half registers it on the configurable-provider directory (the
 * Models page renders it as the provider row's name), and the browser half's
 * row shadow finds that row by matching the rendered name against this
 * literal (see `client/provider-row-shadow.ts`). It must stay a single
 * literal string — the shadow compares `textContent` with it.
 */

export const PROVIDER_DISPLAY_NAME = 'AI Shell (Huawei Cloud)'
