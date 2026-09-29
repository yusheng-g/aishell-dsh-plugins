/**
 * Browser-half entry: mounts the `aishellSkills` Remote namespace and
 * registers the skill-manager section into the web Settings page.
 *
 * All host calls go through the mounted namespace; `RemoteResult` error
 * branches surface as plain `Error` throws so the section component stays
 * transport-agnostic. Catalog command strings never cross the wire.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the ctx.slots merge (the renderer owns the slot registry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the ctx.remote merge.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { TYPERT_REMOTE } from './wire.ts'
import { AishellSkillManagerSection } from './AishellSkillManagerSection.tsx'
import type { AishellInstallState, AishellSkillManagerInjected } from './AishellSkillManagerSection.tsx'
import type { AishellSkillDetail, AishellSkillSummary } from '../types.ts'

/** Required services. */
export const inject = ['slots', 'remote']

/** Unwrap one Remote result, surfacing the error branch as a throw. */
function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    throw new Error(result.error.message)
  }
  return result.value
}

/**
 * Mount the Remote namespace and the settings section.
 *
 * The namespace is consumed through a dependency fiber on
 * `remote.aishellSkills` (the 0.2.0 Gateway registers each mounted namespace
 * as its own service): the plugin-level `inject` cannot name it because this
 * apply is what creates it, so the inner `ctx.inject` parks until `$mount`
 * has registered the service.
 *
 * @param ctx - client runtime.
 * @returns disposer withdrawing both the namespace and the section.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(TYPERT_REMOTE)
  const section = ctx.inject(['remote.aishellSkills', 'slots'], (scope) => {
    const remote = scope.remote.aishellSkills

    const injected: AishellSkillManagerInjected = {
      listSkills: async (): Promise<readonly AishellSkillSummary[]> =>
        (unwrap(await remote.list())).skills,
      skillDetail: async (name: string): Promise<AishellSkillDetail> =>
        unwrap(await remote.detail(name)),
      installSkill: async (name: string): Promise<AishellInstallState> =>
        unwrap(await remote.installSkill(name)),
      removeSkill: async (name: string): Promise<AishellInstallState> =>
        unwrap(await remote.removeSkill(name)),
      refreshCatalog: async () => unwrap(await remote.refresh()),
    }

    scope.slots.inject('settings.section', () =>
      scope.slots.register({
        name: 'settings.section',
        id: 'aishell-skills',
        order: 60,
        label: () => 'Skills',
        inject: () => injected,
      }, AishellSkillManagerSection))
  })
  try {
    await section
  } catch (error) {
    await section.dispose()
    await disposeRemote()
    throw error
  }
  return async () => {
    await section.dispose()
    await disposeRemote()
  }
}
