/**
 * aishell skill-manager host plugin.
 *
 * Mounts the installable-skill manager for Huawei Cloud AI Shell: a catalog
 * store that refreshes `INSTALLABLE_SKILLS.json` from the upstream metadata
 * repository, an install/remove engine that runs catalog commands under fixed
 * allowlists (staged in the skills CLI's fixed global directory, then
 * relocated into the dsh skills home), and the skill-panel routes served
 * through `ctx.connection.fetch`
 * (browser half in `src/client/`). Not-installed catalog skills stay out of
 * the model-visible skill catalog: the agent only sees skills actually
 * installed on this machine, and discovery/install is the user's settings-
 * panel flow.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the ctx.connection merge (the authenticated fetch registry).
import type {} from '@deepseek-ai/dsh-client-connection'
import { CatalogStore } from './catalog.ts'
import { SkillInstallEngine } from './install.ts'
import { createSkillRoutes } from './routes.ts'

/** Default catalog download URL (upstream metadata raw file). */
const DEFAULT_CATALOG_URL =
  'https://raw.gitcode.com/huawei-developers/metadata/raw/master/huaweicloud-skills/INSTALLABLE_SKILLS.json'

/** Default periodic refresh cadence: every 15 minutes. */
const DEFAULT_REFRESH_INTERVAL_MINUTES = 15

/** Fixed directory the skills CLI stages installs into (its global `-g` target). */
const CLI_SKILLS_DIR = join(homedir(), '.agents', 'skills')

/** Fixed catalog download deadline; a stalled refresh fails and keeps the previous file. */
const CATALOG_DOWNLOAD_TIMEOUT_MS = 60_000

/** Fixed per-command deadline for catalog install/remove commands, mirroring the original plugin's timeout. */
const COMMAND_TIMEOUT_MS = 120_000

/** Plugin config. */
export interface Config {
  /** Catalog download URL. */
  readonly catalogUrl?: string
  /** Local catalog file path. Default: `~/.dsh/INSTALLABLE_SKILLS.json`. */
  readonly catalogPath?: string
  /** Skill installation directory. Default: `~/.dsh/skills`. */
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

/** Services required before activation: the subprocess and connection seams. */
export const inject = ['subprocess', 'connection']

/**
 * Mount the catalog store, install engine, and the skill-panel routes.
 * @param ctx - host context.
 * @param config - resolved plugin configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const dshHome = resolveDshHome()
  const catalogPath = config.catalogPath ?? join(dshHome, 'INSTALLABLE_SKILLS.json')
  const skillsDir = config.skillsDir ?? join(dshHome, 'skills')
  const logger = ctx.logger('aishell-skill-manager')

  const catalog = new CatalogStore({
    url: config.catalogUrl ?? DEFAULT_CATALOG_URL,
    path: catalogPath,
    refreshIntervalMs: (config.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES) * 60_000,
    downloadTimeoutMs: CATALOG_DOWNLOAD_TIMEOUT_MS,
    logger,
  })
  const installer = new SkillInstallEngine({
    skillsDir,
    cliSkillsDir: CLI_SKILLS_DIR,
    subprocess: ctx.subprocess,
    commandTimeoutMs: COMMAND_TIMEOUT_MS,
    logger,
  })
  // Replay the journal before any route can trigger a new operation; the
  // engine's per-name locks serialize any overlap with user actions.
  void installer.recover().catch(error => {
    logger.warn(
      'aishell-skill-manager: startup recovery failed: %s',
      error instanceof Error ? error.message : String(error),
    )
  })
  const stopRefresh = catalog.start()
  const routes = createSkillRoutes({ catalog, installer, skillsDir })

  // One registration per path: the route registry keys on the path and holds
  // a method set, so a second registration of the same path would throw.
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/aishell/skills',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: routes.list,
  }), 'aishell-skill-manager: skills list route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/aishell/skills/detail',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: routes.detail,
  }), 'aishell-skill-manager: skill detail route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/aishell/skills/install',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: routes.install,
  }), 'aishell-skill-manager: skill install route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/aishell/skills/remove',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: routes.remove,
  }), 'aishell-skill-manager: skill remove route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/aishell/skills/refresh',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: routes.refresh,
  }), 'aishell-skill-manager: catalog refresh route')

  ctx.effect(() => () => {
    stopRefresh()
  })
}
