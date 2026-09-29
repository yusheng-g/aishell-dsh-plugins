/**
 * Skill-manager Host routes: the settings-panel API over the catalog and the
 * install engine, served through `ctx.connection.fetch` — the framework's
 * authenticated browser↔Host channel and this repository's guideline for
 * third-party plugins.
 *
 * Route bodies are camelCase and carry no catalog command strings — the
 * browser receives names, descriptions, and install state, and triggers
 * actions by name. Commands never leave the host process. Request aborts
 * propagate: the connection bridge aborts `request.signal` when the browser
 * cancels, and it flows into the install engine and catalog refresh.
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/routes
 */

import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { AishellSkillDetail, AishellSkillSummary, CatalogEntry } from './types.ts'
import type { CatalogStore } from './catalog.ts'
import type { SkillInstaller } from './install.ts'
import { errorMessage } from './error.ts'
import { isSkillInstalled, isSkillUpgradeable } from './install.ts'

/** Largest request body accepted; a real payload is a single skill name. */
const MAX_BODY_BYTES = 4 * 1024

/** Stable error code carried on every error response. */
export type SkillRouteErrorCode =
  | 'aishell-skills/catalog-unavailable'
  | 'aishell-skills/invalid-name'
  | 'aishell-skills/not-found'
  | 'aishell-skills/install-failed'
  | 'aishell-skills/remove-failed'

/** Constructor inputs for {@link createSkillRoutes}. */
export interface SkillRoutesDeps {
  /** Catalog entries source. */
  readonly catalog: CatalogStore
  /** Install/remove engine. */
  readonly installer: SkillInstaller
  /** Directory containing one installed folder per skill. */
  readonly skillsDir: string
}

/**
 * The five skill-panel routes, bound to their collaborators.
 *
 * Returned as plain `(request) => Promise<Response>` handlers so a test can
 * drive them with a real `Request` and assert on the `Response` alone — the
 * behavior worth pinning is that catalog command strings never appear in a
 * response and that request cancellation reaches the engine.
 */
export function createSkillRoutes(deps: SkillRoutesDeps): {
  list: (request: Request) => Promise<Response>
  detail: (request: Request) => Promise<Response>
  install: (request: Request) => Promise<Response>
  remove: (request: Request) => Promise<Response>
  refresh: (request: Request) => Promise<Response>
} {
  return {
    /** List every catalog skill with its install state. */
    list: async (request: Request): Promise<Response> => {
      void request
      try {
        const entries = await deps.catalog.entries()
        const skills = await Promise.all(entries.map(async entry => await summaryFor(deps, entry)))
        return jsonResponse({ skills })
      } catch (error) {
        return errorResponse(503, 'aishell-skills/catalog-unavailable', `catalog unavailable: ${errorMessage(error)}`)
      }
    },

    /** One skill's full catalog detail, selected by the `skillName` query parameter. */
    detail: async (request: Request): Promise<Response> => {
      const skillName = new URL(request.url).searchParams.get('skillName') ?? ''
      if (!isSkillName(skillName)) {
        return errorResponse(400, 'aishell-skills/invalid-name', `invalid skill name "${skillName}"`)
      }
      let entry: CatalogEntry | undefined
      try {
        entry = await deps.catalog.find(skillName)
      } catch (error) {
        return errorResponse(503, 'aishell-skills/catalog-unavailable', `catalog unavailable: ${errorMessage(error)}`)
      }
      if (entry === undefined) {
        return errorResponse(404, 'aishell-skills/not-found', `skill "${skillName}" is not in the catalog`)
      }
      const summary = await summaryFor(deps, entry)
      const detail: AishellSkillDetail = {
        ...summary,
        frontmatter: entry.frontmatter ?? {},
        skillMd: entry.skillMd,
      }
      return jsonResponse(detail)
    },

    /** Install one catalog skill; a browser cancel aborts the install command. */
    install: async (request: Request): Promise<Response> => {
      const entry = await entryForAction(deps, request)
      if (entry instanceof Response) return entry
      try {
        return jsonResponse(await deps.installer.install(entry, request.signal))
      } catch (error) {
        return errorResponse(500, 'aishell-skills/install-failed', `skill "${entry.name}": ${errorMessage(error)}`)
      }
    },

    /** Remove one catalog skill; a browser cancel aborts the remove command. */
    remove: async (request: Request): Promise<Response> => {
      const entry = await entryForAction(deps, request)
      if (entry instanceof Response) return entry
      try {
        return jsonResponse(await deps.installer.remove(entry, request.signal))
      } catch (error) {
        return errorResponse(500, 'aishell-skills/remove-failed', `skill "${entry.name}": ${errorMessage(error)}`)
      }
    },

    /** Refresh the catalog from the network immediately; a browser cancel aborts the download. */
    refresh: async (request: Request): Promise<Response> => {
      try {
        const entries = await deps.catalog.refresh(request.signal)
        return jsonResponse({ count: entries.length })
      } catch (error) {
        if (request.signal.aborted) throw error
        return errorResponse(503, 'aishell-skills/catalog-unavailable', `catalog refresh failed: ${errorMessage(error)}`)
      }
    },
  }
}

/** One JSON success response the browser half unwraps. */
function jsonResponse(body: unknown): Response {
  return Response.json(body, { headers: { 'cache-control': 'no-store' } })
}

/** One JSON error response carrying the stable route error code. */
function errorResponse(status: number, code: SkillRouteErrorCode, error: string): Response {
  return Response.json({ ok: false, code, error }, { status })
}

/** Read one bounded JSON object body, or answer the malformed-body error. */
async function readJsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) {
    return errorResponse(400, 'aishell-skills/invalid-name', 'request body too large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return errorResponse(400, 'aishell-skills/invalid-name', 'request body is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return errorResponse(400, 'aishell-skills/invalid-name', 'request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

/**
 * Resolve the install/remove target entry: read the body, validate the skill
 * name, and find the catalog entry. A `Response` return is the error answer.
 */
async function entryForAction(deps: SkillRoutesDeps, request: Request): Promise<CatalogEntry | Response> {
  const body = await readJsonBody(request)
  if (body instanceof Response) return body
  const skillName = body.skillName
  if (typeof skillName !== 'string' || !isSkillName(skillName)) {
    return errorResponse(400, 'aishell-skills/invalid-name', `invalid skill name ${JSON.stringify(skillName)}`)
  }
  try {
    const entry = await deps.catalog.find(skillName)
    if (entry === undefined) {
      return errorResponse(404, 'aishell-skills/not-found', `skill "${skillName}" is not in the catalog`)
    }
    return entry
  } catch (error) {
    return errorResponse(503, 'aishell-skills/catalog-unavailable', `catalog unavailable: ${errorMessage(error)}`)
  }
}

/** Compute one entry's on-disk summary. */
async function summaryFor(deps: SkillRoutesDeps, entry: CatalogEntry): Promise<AishellSkillSummary> {
  const installed = await isSkillInstalled(deps.skillsDir, entry.name)
  return {
    name: entry.name,
    description: catalogDescription(entry),
    installed,
    upgradeable: installed
      ? await isSkillUpgradeable(deps.skillsDir, entry.name, entry.skillFolderMd5)
      : false,
  }
}

/** Routing description of a catalog entry; the text lives in its frontmatter. */
function catalogDescription(entry: CatalogEntry): string {
  const description = entry.frontmatter?.['description']
  return typeof description === 'string' ? description : ''
}
