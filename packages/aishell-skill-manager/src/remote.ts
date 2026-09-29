/**
 * Host owner of the `aishellSkills` Remote namespace: the settings-panel API
 * over the catalog and the install engine.
 *
 * Wire DTOs are camelCase and carry no catalog command strings — the browser
 * receives names, descriptions, and install state, and triggers actions by
 * name. Commands never leave the host process.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/remote
 */

import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { AishellSkillDetail, AishellSkillSummary, CatalogEntry } from './types.ts'
import type { CatalogStore } from './catalog.ts'
import type { InstallOutcome, SkillInstallEngine } from './install.ts'
import { isSkillInstalled, isSkillUpgradeable } from './install.ts'

/** Constructor inputs for {@link AishellSkillsRemote}. */
export interface AishellSkillsRemoteDeps {
  /** Catalog entries source. */
  readonly catalog: CatalogStore
  /** Install/remove engine. */
  readonly installer: SkillInstallEngine
  /** Directory containing one installed folder per skill. */
  readonly skillsDir: string
}

/** Remote surface of the skill manager, dispatched by the API Gateway. */
export class AishellSkillsRemote extends TypertRemoteService {
  private readonly deps: AishellSkillsRemoteDeps

  /**
   * Register the service and bind it to the `aishellSkills` namespace.
   * @param ctx - host context owning this registration's fiber.
   * @param deps - catalog, install engine, and skills directory.
   */
  constructor(ctx: Context, deps: AishellSkillsRemoteDeps) {
    super(ctx, 'aishellSkillsRemote', { namespace: 'aishellSkills' })
    this.deps = deps
  }

  /**
   * List every catalog skill with its install state.
   * @param signal - caller cancellation for the catalog read.
   * @returns summaries in catalog order.
   * @throws RemoteError `aishell-skills/catalog-unavailable` when the catalog
   *   cannot be read and no refresh has succeeded.
   */
  @Remote
  async list(signal: AbortSignal): Promise<{ skills: readonly AishellSkillSummary[] }> {
    const entries = await this.catalogEntries(signal)
    const skills = await Promise.all(entries.map(async entry => await this.summaryFor(entry)))
    return { skills }
  }

  /**
   * Get one skill's full catalog detail.
   *
   * The parameter is `skillName`, not `name`, because SRC Remote wire
   * fields are the bundled method's source parameter names: `name` collides
   * with the module-level cordis `name` export and the bundler renames it,
   * which would change the wire contract.
   *
   * @param skillName - exact kebab-case skill name.
   * @param signal - caller cancellation for the catalog read.
   * @returns the summary plus frontmatter and published `SKILL.md` text.
   * @throws RemoteError `aishell-skills/invalid-name` or `aishell-skills/not-found`.
   */
  @Remote
  async detail(skillName: string, signal: AbortSignal): Promise<AishellSkillDetail> {
    const entry = await this.catalogEntryFor(skillName, signal)
    const summary = await this.summaryFor(entry)
    return {
      ...summary,
      frontmatter: entry.frontmatter ?? {},
      skillMd: entry.skillMd,
    }
  }

  /**
   * Install one catalog skill.
   *
   * Wire-named `installSkill`: the Gateway client rejects a namespace method
   * whose name collides with a member of the mounted namespace service
   * (`install` is one), so Remote verbs use `<verb><Noun>` like
   * `installBundle` on the plugin-manager namespace.
   *
   * @param skillName - exact kebab-case skill name; named to survive bundling
   *   (see {@link detail}).
   * @param signal - caller cancellation; aborts the install command mid-run.
   * @returns the verified post-install state.
   * @throws RemoteError `aishell-skills/invalid-name`, `aishell-skills/not-found`,
   *   or `aishell-skills/install-failed`.
   */
  @Remote
  async installSkill(skillName: string, signal: AbortSignal): Promise<InstallOutcome> {
    const entry = await this.catalogEntryFor(skillName, signal)
    try {
      return await this.deps.installer.install(entry, signal)
    } catch (error) {
      throw installRemoteError('aishell-skills/install-failed', skillName, error)
    }
  }

  /**
   * Remove one catalog skill.
   *
   * Wire-named `removeSkill` for the same namespace-service collision reason
   * as {@link installSkill}.
   *
   * @param skillName - exact kebab-case skill name; named to survive bundling
   *   (see {@link detail}).
   * @param signal - caller cancellation; aborts the remove command mid-run.
   * @returns the verified post-remove state.
   * @throws RemoteError `aishell-skills/invalid-name`, `aishell-skills/not-found`,
   *   or `aishell-skills/remove-failed`.
   */
  @Remote
  async removeSkill(skillName: string, signal: AbortSignal): Promise<InstallOutcome> {
    const entry = await this.catalogEntryFor(skillName, signal)
    try {
      return await this.deps.installer.remove(entry, signal)
    } catch (error) {
      throw installRemoteError('aishell-skills/remove-failed', skillName, error)
    }
  }

  /**
   * Refresh the catalog from the network immediately.
   * @param signal - caller cancellation for the download.
   * @returns the entry count after the refresh.
   * @throws RemoteError `aishell-skills/catalog-unavailable` when the refresh fails.
   */
  @Remote
  async refresh(signal: AbortSignal): Promise<{ count: number }> {
    try {
      const entries = await this.deps.catalog.refresh(signal)
      return { count: entries.length }
    } catch (error) {
      throw new RemoteError(
        'aishell-skills/catalog-unavailable',
        `catalog refresh failed: ${errorMessage(error)}`,
        {},
        { cause: error },
      )
    }
  }

  /** Read catalog entries or fail with the catalog-unavailable code. */
  private async catalogEntries(signal: AbortSignal): Promise<readonly CatalogEntry[]> {
    void signal
    try {
      return await this.deps.catalog.entries()
    } catch (error) {
      throw new RemoteError(
        'aishell-skills/catalog-unavailable',
        `catalog unavailable: ${errorMessage(error)}`,
        {},
        { cause: error },
      )
    }
  }

  /** Resolve one validated name to its catalog entry. */
  private async catalogEntryFor(name: string, signal: AbortSignal): Promise<CatalogEntry> {
    if (!isSkillName(name)) {
      throw new RemoteError('aishell-skills/invalid-name', `invalid skill name "${name}"`, { name })
    }
    const entry = await this.deps.catalog.find(name)
    if (entry === undefined) {
      throw new RemoteError('aishell-skills/not-found', `skill "${name}" is not in the catalog`, { name })
    }
    void signal
    return entry
  }

  /** Compute one entry's on-disk summary. */
  private async summaryFor(entry: CatalogEntry): Promise<AishellSkillSummary> {
    const installed = await isSkillInstalled(this.deps.skillsDir, entry.name)
    return {
      name: entry.name,
      description: catalogDescription(entry),
      installed,
      upgradeable: installed
        ? await isSkillUpgradeable(this.deps.skillsDir, entry.name, entry.skillFolderMd5)
        : false,
    }
  }
}

/** Message text of one caught error, for wire diagnostics. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Build the install/remove failure for one skill name. */
function installRemoteError(
  code: 'aishell-skills/install-failed' | 'aishell-skills/remove-failed',
  name: string,
  error: unknown,
): RemoteError {
  return new RemoteError(code, `skill "${name}": ${errorMessage(error)}`, { name, reason: errorMessage(error) }, {
    cause: error,
  })
}

/** Routing description of a catalog entry; the text lives in its frontmatter. */
function catalogDescription(entry: CatalogEntry): string {
  const description = entry.frontmatter?.['description']
  return typeof description === 'string' ? description : ''
}
