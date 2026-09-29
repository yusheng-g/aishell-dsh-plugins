/**
 * Shared type declarations for the aishell skill-manager plugin.
 *
 * This module contains only types — no runtime code. `INSTALLABLE_SKILLS.json`
 * is an externally owned, frozen format; the snake_case wire names appear only
 * inside the catalog parser boundary (`src/catalog.ts`), everything past it is
 * camelCase.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/types
 */

import type { Logger } from '@deepseek-ai/cordis'

/** Diagnostic logger the host modules receive (`ctx.logger(name)` provides it). */
export type DiagnosticLogger = Pick<Logger, 'warn'>

/** One executable command carried by a catalog entry. */
export interface CatalogCommand {
  /** Program name; must pass the install allowlist to execute. */
  readonly cmd: string
  /** Literal argv entries; never shell-interpreted. */
  readonly args: readonly string[]
}

/** One parsed `INSTALLABLE_SKILLS.json` entry. */
export interface CatalogEntry {
  /** Kebab-case skill name; the candidate key for install and lookup. */
  readonly name: string
  /** Frontmatter object from the skill's `SKILL.md`; the description text lives here. */
  readonly frontmatter?: Readonly<Record<string, unknown>> | undefined
  /** Full `SKILL.md` text as published by the catalog; preview material only. */
  readonly skillMd: string
  /** Install command; absent entries cannot be installed, only listed. */
  readonly installCmd?: CatalogCommand | undefined
  /** Remove command; absent entries cannot be removed through the engine. */
  readonly removeCmd?: CatalogCommand | undefined
  /** Aggregate folder MD5 the upstream generator computed for the skill folder. */
  readonly skillFolderMd5: string
}

/** Invocation-neutral summary of one catalog skill, as served over the skill-panel routes. */
export interface AishellSkillSummary {
  /** Kebab-case skill name. */
  readonly name: string
  /** Routing description from the catalog frontmatter. */
  readonly description: string
  /** Whether the skill folder exists on this machine. */
  readonly installed: boolean
  /** Installed and differing from the catalog's folder MD5. */
  readonly upgradeable: boolean
}

/** Full detail of one catalog skill, as served over the skill-panel routes. */
export interface AishellSkillDetail extends AishellSkillSummary {
  /** Frontmatter object from the skill's `SKILL.md`. */
  readonly frontmatter: Readonly<Record<string, unknown>>
  /** Full `SKILL.md` text as published by the catalog. */
  readonly skillMd: string
}
