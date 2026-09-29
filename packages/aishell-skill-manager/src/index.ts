/**
 * aishell skill-manager host plugin.
 *
 * Mounts the installable-skill manager for Huawei Cloud AI Shell: a catalog
 * store that refreshes `INSTALLABLE_SKILLS.json` from the upstream metadata
 * repository, an install/remove engine that runs catalog commands under fixed
 * allowlists, and the `aishellSkills` Remote consumed by the settings panel
 * (browser half in `src/client/`). Not-installed catalog skills stay out of
 * the model-visible skill catalog: the agent only sees skills actually
 * installed on this machine, and discovery/install is the user's settings-
 * panel flow.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CatalogStore } from './catalog.ts'
import { SkillInstallEngine } from './install.ts'
import { AishellSkillsRemote } from './remote.ts'

/** Default catalog download URL (upstream metadata raw file). */
const DEFAULT_CATALOG_URL =
  'https://raw.gitcode.com/huawei-developers/metadata/raw/master/huaweicloud-skills/INSTALLABLE_SKILLS.json'

/** Default periodic refresh cadence: once per day. */
const DEFAULT_REFRESH_INTERVAL_MINUTES = 1440

/** Plugin config. */
export interface Config {
  /** Catalog download URL. */
  readonly catalogUrl?: string
  /** Local catalog file path. Default: `~/.agents/INSTALLABLE_SKILLS.json`. */
  readonly catalogPath?: string
  /** Skill installation directory. Default: `~/.agents/skills`. */
  readonly skillsDir?: string
  /** Periodic catalog refresh interval in minutes; `0` refreshes at startup only. */
  readonly refreshIntervalMinutes?: number
}

/** Validated plugin configuration. */
export const Config: z<Config> = z.object({
  catalogUrl: z.string().min(1),
  catalogPath: z.string().min(1),
  skillsDir: z.string().min(1),
  refreshIntervalMinutes: z.number().min(0),
})

/** Cordis plugin identity. */
export const name = 'aishell-skill-manager'

/** Services required before activation: the subprocess seam. */
export const inject = ['subprocess']

/**
 * Mount the catalog store, install engine, and Remote.
 * @param ctx - host context.
 * @param config - resolved plugin configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogPath = config.catalogPath ?? join(homedir(), '.agents', 'INSTALLABLE_SKILLS.json')
  const skillsDir = config.skillsDir ?? join(homedir(), '.agents', 'skills')
  const logger = ctx.logger('aishell-skill-manager')

  const catalog = new CatalogStore({
    url: config.catalogUrl ?? DEFAULT_CATALOG_URL,
    path: catalogPath,
    refreshIntervalMs: (config.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES) * 60_000,
    logger,
  })
  const installer = new SkillInstallEngine({ skillsDir, subprocess: ctx.subprocess, logger })
  const stopRefresh = catalog.start()
  new AishellSkillsRemote(ctx, { catalog, installer, skillsDir })

  ctx.effect(() => () => {
    stopRefresh()
  })
}
