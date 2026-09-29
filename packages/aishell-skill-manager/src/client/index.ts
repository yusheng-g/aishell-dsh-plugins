/**
 * Browser-half entry: registers the skill-manager section into the web
 * Settings page.
 *
 * All host calls go through the authenticated `ctx.connection.fetch` routes
 * (`api/aishell/skills/...`, document-relative so the request returns to the
 * serving origin and the auth cookie applies). Error responses surface as
 * plain `Error` throws carrying the route's message so the section component
 * stays transport-agnostic. Catalog command strings never cross the wire.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { AishellSkillManagerSection } from './AishellSkillManagerSection.tsx'
import type { AishellInstallState, AishellSkillManagerInjected } from './AishellSkillManagerSection.tsx'
import type { AishellSkillDetail, AishellSkillSummary } from '../types.ts'

/** Skill-panel routes, document-relative (the serving origin carries the auth cookie). */
const LIST_ROUTE = 'api/aishell/skills'
const DETAIL_ROUTE = 'api/aishell/skills/detail'
const INSTALL_ROUTE = 'api/aishell/skills/install'
const REMOVE_ROUTE = 'api/aishell/skills/remove'
const REFRESH_ROUTE = 'api/aishell/skills/refresh'

/** Required services. */
export const inject = ['slots']

/** Unwrap one JSON response, surfacing the error body as a throw. */
async function unwrap<T>(response: Response): Promise<T> {
  if (response.ok) return await response.json() as T
  let message = `${response.status} ${response.statusText}`
  try {
    const body = await response.json() as { error?: unknown }
    if (typeof body.error === 'string' && body.error !== '') message = body.error
  } catch {
    // A non-JSON error body keeps the status line.
  }
  throw new Error(message)
}

/** One GET returning unwrapped JSON; `signal` propagates a browser cancel to the host. */
async function getJson<T>(route: string, signal?: AbortSignal): Promise<T> {
  return await unwrap<T>(await fetch(route, signal !== undefined ? { signal } : {}))
}

/** One POST with a JSON body returning unwrapped JSON. */
async function postJson<T>(route: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return await unwrap<T>(await fetch(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal !== undefined ? { signal } : {}),
  }))
}

/** Register the skill-manager settings section. */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section',
      id: 'aishell-skills',
      order: 60,
      label: () => 'Skills',
      inject: (): AishellSkillManagerInjected => ({
        listSkills: (signal?: AbortSignal): Promise<readonly AishellSkillSummary[]> =>
          getJson<{ skills: readonly AishellSkillSummary[] }>(LIST_ROUTE, signal).then(result => result.skills),
        skillDetail: (name: string, signal?: AbortSignal): Promise<AishellSkillDetail> =>
          getJson<AishellSkillDetail>(`${DETAIL_ROUTE}?skillName=${encodeURIComponent(name)}`, signal),
        installSkill: (name: string, signal?: AbortSignal): Promise<AishellInstallState> =>
          postJson<AishellInstallState>(INSTALL_ROUTE, { skillName: name }, signal),
        removeSkill: (name: string, signal?: AbortSignal): Promise<AishellInstallState> =>
          postJson<AishellInstallState>(REMOVE_ROUTE, { skillName: name }, signal),
        refreshCatalog: (signal?: AbortSignal): Promise<{ count: number }> =>
          postJson<{ count: number }>(REFRESH_ROUTE, undefined, signal),
      }),
    }, AishellSkillManagerSection))
}
