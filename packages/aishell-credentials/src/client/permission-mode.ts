/**
 * Client half of the permission-mode switch, shared by both chips.
 *
 * The mode lives in the MCP server process, not in DSH. A Host route relays to
 * it over the plugin's own MCP connection; this module owns the fetch and the
 * state hook so the composer chip and the hero chip cannot drift apart.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/permission-mode
 */

import { useEffect, useState } from 'react'

/**
 * Host permission route, written document-relative for the same reason as the
 * credential route: the served index carries `<base href="./">`, so the
 * request lands on the origin that holds the browser session cookie the
 * route's authentication fence requires.
 */
export const PERMISSION_ROUTE = 'api/aishell/permission'

/** The two modes, as the server spells them. */
export type PermissionMode = 'read_only' | 'read_write'

/** Narrow an unknown value to a mode. */
function asMode(value: unknown): PermissionMode | undefined {
  return value === 'read_only' || value === 'read_write' ? value : undefined
}

/**
 * Read the current mode from the Host route.
 *
 * @returns the mode, or `undefined` when it could not be read — a broken link
 *          must not be rendered as a working lock, so an unreadable mode is
 *          reported as unknown, never as `read_only`.
 */
export async function readPermissionMode(): Promise<PermissionMode | undefined> {
  try {
    const response = await fetch(PERMISSION_ROUTE)
    const body = await response.json() as { ok?: boolean; mode?: unknown }
    if (body.ok !== true) return undefined
    return asMode(body.mode)
  } catch {
    return undefined
  }
}

/**
 * Write the mode through the Host route.
 *
 * @param mode - the mode to apply.
 * @returns the mode the server reports afterwards, or `undefined` on failure.
 */
export async function writePermissionMode(mode: PermissionMode): Promise<PermissionMode | undefined> {
  try {
    const response = await fetch(PERMISSION_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
    })
    const body = await response.json() as { ok?: boolean; mode?: unknown }
    if (body.ok !== true) return undefined
    return asMode(body.mode)
  } catch {
    return undefined
  }
}

/** State and toggle for a permission-mode control. */
export interface PermissionModeControl {
  /** Mode in effect, or `undefined` while unknown. */
  readonly mode: PermissionMode | undefined
  /** True while a write is in flight. */
  readonly busy: boolean
  /** Flip to the other mode. No-op while unknown or busy. */
  readonly toggle: () => void
}

/**
 * Subscribe a control to the permission mode.
 *
 * Reads once on mount. The mode is server state that only a person changes, so
 * there is no poll — a second surface flipping it is not a case this handles;
 * each surface re-reads on its own mount.
 *
 * @returns the current mode, a busy flag, and the toggle.
 */
export function usePermissionMode(): PermissionModeControl {
  const [mode, setMode] = useState<PermissionMode | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void (async () => {
      const read = await readPermissionMode()
      if (live && read !== undefined) setMode(read)
    })()
    return () => { live = false }
  }, [])

  const toggle = (): void => {
    if (mode === undefined || busy) return
    const next: PermissionMode = mode === 'read_only' ? 'read_write' : 'read_only'
    setBusy(true)
    void (async () => {
      const applied = await writePermissionMode(next)
      // Only adopt what the server confirms; a failed write leaves the button
      // showing the mode that is still in effect.
      if (applied !== undefined) setMode(applied)
      setBusy(false)
    })()
  }

  return { mode, busy, toggle }
}