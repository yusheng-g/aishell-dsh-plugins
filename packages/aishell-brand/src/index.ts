/**
 * Node-half entry for the aishell brand plugin.
 *
 * This package is browser-only (brand slots live in the web client). The Node
 * half is a no-op cordis plugin — it exists so the cordis loader can mount the
 * package as a loader entry, which makes its `dsh.client` declaration visible
 * to the client-modules scanner and its browser bundle (`lib/client.js`)
 * discoverable at `/plugins/<id>/client.js`.
 *
 * @module @huaweidevtools/aishell-dsh-brand
 */

import type { Context } from '@deepseek-ai/cordis'

export const name = 'aishell-brand'
export const inject: readonly string[] = []

export function apply(_ctx: Context): void {
  // No-op: all logic is in the browser half (src/client/).
}
