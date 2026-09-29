/**
 * Client-side Remote contribution for `aishellSkills`.
 *
 * The descriptor list is hand-written where generated clients use typert
 * codegen: this repository does not run the generator, and the shapes are
 * small. Wire values are validated at the boundary with local parse functions
 * (the host enforces the same contracts server-side); the skill-name grammar
 * is duplicated locally because the client bundle must not import the host's
 * `dsh-skill` registry package.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/client/wire
 */

import type {
  InvocationDescriptor,
  RemoteResult,
  TypertRemoteContribution,
  TypertSchema,
} from '@deepseek-ai/dsh-typert-protocol'
import type { AishellSkillDetail, AishellSkillSummary } from '../types.ts'

/** Owning package identity for the contribution. */
const PACKAGE = '@huaweicloud/aishell-dsh-skill-manager'

/** Stable identity prefix shared by every descriptor. */
const ID_PREFIX = `${PACKAGE}#aishellSkills`

/** Host service key the Gateway dispatches to. */
const SERVICE = 'aishellSkillsRemote'

/** Public skill-name grammar, mirroring `isSkillName` from `dsh-skill`. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Typed client face of the mounted namespace. */
export interface AishellSkillsClientNamespace {
  /** List every catalog skill with its install state. */
  list: (signal?: AbortSignal) => Promise<RemoteResult<{ skills: readonly AishellSkillSummary[] }>>
  /** Get one skill's full catalog detail. */
  detail: (skillName: string, signal?: AbortSignal) => Promise<RemoteResult<AishellSkillDetail>>
  /**
   * Install one catalog skill.
   *
   * Wire-named `installSkill`: the Gateway client rejects a namespace method
   * named like a member of the mounted namespace service (`install` is one).
   */
  installSkill: (skillName: string, signal?: AbortSignal) => Promise<RemoteResult<{ installed: boolean; upgradeable: boolean }>>
  /** Remove one catalog skill; wire-named for the same collision reason as {@link AishellSkillsClientNamespace.installSkill}. */
  removeSkill: (skillName: string, signal?: AbortSignal) => Promise<RemoteResult<{ installed: boolean; upgradeable: boolean }>>
  /** Refresh the catalog from the network immediately. */
  refresh: (signal?: AbortSignal) => Promise<RemoteResult<{ count: number }>>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    /** Skill-manager settings-panel API. */
    aishellSkills: AishellSkillsClientNamespace
  }
}

/** Whether a value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Parse one skill-name parameter. */
const skillNameSchema: TypertSchema<string> = {
  parse(value: unknown): string {
    if (typeof value !== 'string' || !SKILL_NAME.test(value)) {
      throw new TypeError(`invalid skill name ${JSON.stringify(value)}`)
    }
    return value
  },
}

/** Parse one install-state field pair. */
const installStateSchema: TypertSchema<{ installed: boolean; upgradeable: boolean }> = {
  parse(value: unknown): { installed: boolean; upgradeable: boolean } {
    if (!isRecord(value)) throw new TypeError('install state is not an object')
    const { installed, upgradeable } = value
    if (typeof installed !== 'boolean') throw new TypeError('install state "installed" is not a boolean')
    if (typeof upgradeable !== 'boolean') throw new TypeError('install state "upgradeable" is not a boolean')
    return { installed, upgradeable }
  },
}

/** Parse one skill summary. */
const summarySchema: TypertSchema<AishellSkillSummary> = {
  parse(value: unknown): AishellSkillSummary {
    if (!isRecord(value)) throw new TypeError('skill summary is not an object')
    const { name, description, installed, upgradeable } = value
    if (typeof name !== 'string') throw new TypeError('skill summary "name" is not a string')
    if (typeof description !== 'string') throw new TypeError('skill summary "description" is not a string')
    if (typeof installed !== 'boolean') throw new TypeError('skill summary "installed" is not a boolean')
    if (typeof upgradeable !== 'boolean') throw new TypeError('skill summary "upgradeable" is not a boolean')
    return { name, description, installed, upgradeable }
  },
}

/** Parse the `list` result. */
const listResultSchema: TypertSchema<{ skills: readonly AishellSkillSummary[] }> = {
  parse(value: unknown): { skills: readonly AishellSkillSummary[] } {
    if (!isRecord(value)) throw new TypeError('list result is not an object')
    const { skills } = value
    if (!Array.isArray(skills)) throw new TypeError('list result "skills" is not an array')
    return { skills: skills.map(summarySchema.parse) }
  },
}

/** Parse the `detail` result. */
const detailResultSchema: TypertSchema<AishellSkillDetail> = {
  parse(value: unknown): AishellSkillDetail {
    const summary = summarySchema.parse(value)
    if (!isRecord(value)) throw new TypeError('skill detail is not an object')
    const { frontmatter, skillMd } = value
    if (!isRecord(frontmatter)) throw new TypeError('skill detail "frontmatter" is not an object')
    if (typeof skillMd !== 'string') throw new TypeError('skill detail "skillMd" is not a string')
    return { ...summary, frontmatter, skillMd }
  },
}

/** Parse the `refresh` result. */
const refreshResultSchema: TypertSchema<{ count: number }> = {
  parse(value: unknown): { count: number } {
    if (!isRecord(value)) throw new TypeError('refresh result is not an object')
    const { count } = value
    if (typeof count !== 'number' || !Number.isInteger(count)) {
      throw new TypeError('refresh result "count" is not an integer')
    }
    return { count }
  },
}

/**
 * One skill-name parameter descriptor. The wire field is `skillName`, not
 * `name`: the host-side SRC Remote derives its expected wire fields from the
 * bundled method's source parameter names, and `name` would collide with the
 * module-level cordis `name` export during bundling.
 */
const skillNameParameter = (wire: string): InvocationDescriptor['parameters'][number] => ({
  name: 'skillName',
  wire,
  source: 'json',
  codec: { mode: 'strict', typeSymbol: `${ID_PREFIX}:${wire}`, create: () => skillNameSchema },
})

/** Cancellation marker for methods that take a trailing caller signal. */
const signalCancellation = { parameter: 'signal' } as const

/** Client contribution mounted by `ctx.remote.$mount`. */
export const TYPERT_REMOTE: TypertRemoteContribution = {
  package: PACKAGE,
  descriptors: [
    {
      id: `${ID_PREFIX}/list`,
      service: SERVICE,
      namespace: 'aishellSkills',
      method: 'list',
      invocation: { kind: 'direct' },
      cancellation: signalCancellation,
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: `${ID_PREFIX}/list:result`,
        create: () => listResultSchema,
      },
    },
    {
      id: `${ID_PREFIX}/detail`,
      service: SERVICE,
      namespace: 'aishellSkills',
      method: 'detail',
      invocation: { kind: 'direct' },
      cancellation: signalCancellation,
      parameters: [skillNameParameter('skillName')],
      result: {
        mode: 'strict',
        typeSymbol: `${ID_PREFIX}/detail:result`,
        create: () => detailResultSchema,
      },
    },
    {
      id: `${ID_PREFIX}/installSkill`,
      service: SERVICE,
      namespace: 'aishellSkills',
      method: 'installSkill',
      invocation: { kind: 'direct' },
      cancellation: signalCancellation,
      parameters: [skillNameParameter('skillName')],
      result: {
        mode: 'strict',
        typeSymbol: `${ID_PREFIX}/installSkill:result`,
        create: () => installStateSchema,
      },
    },
    {
      id: `${ID_PREFIX}/removeSkill`,
      service: SERVICE,
      namespace: 'aishellSkills',
      method: 'removeSkill',
      invocation: { kind: 'direct' },
      cancellation: signalCancellation,
      parameters: [skillNameParameter('skillName')],
      result: {
        mode: 'strict',
        typeSymbol: `${ID_PREFIX}/removeSkill:result`,
        create: () => installStateSchema,
      },
    },
    {
      id: `${ID_PREFIX}/refresh`,
      service: SERVICE,
      namespace: 'aishellSkills',
      method: 'refresh',
      invocation: { kind: 'direct' },
      cancellation: signalCancellation,
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: `${ID_PREFIX}/refresh:result`,
        create: () => refreshResultSchema,
      },
    },
  ],
}
