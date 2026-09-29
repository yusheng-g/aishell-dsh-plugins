import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CatalogStore } from '../src/catalog.ts'
import { createSkillRoutes } from '../src/routes.ts'
import type { SkillInstaller } from '../src/install.ts'

/** Silent logger for store construction in tests. */
const silentLogger = { warn: () => {} }

/** Download deadline generous enough never to fire in ordinary tests. */
const DOWNLOAD_TIMEOUT_MS = 5_000

/** Base URL the requests are built against; only the pathname and query matter. */
const ORIGIN = 'http://127.0.0.1:3080'

/** One catalog document with a single entry. */
function catalogText(): string {
  return JSON.stringify({
    skills: [
      {
        name: 'demo-skill',
        frontmatter: { description: 'Demo description.' },
        skill_md: '# demo body',
        install_cmd: { cmd: 'npx', args: ['add'] },
        remove_cmd: { cmd: 'npx', args: ['remove'] },
        skill_folder_md5: '',
      },
    ],
  })
}

/** Routes over a temp catalog, a fake installer, and a temp skills dir. */
async function makeRoutes(installImpl?: SkillInstaller['install'], removeImpl?: SkillInstaller['remove']): Promise<{
  routes: ReturnType<typeof createSkillRoutes>
  dir: string
  skillsDir: string
  installer: SkillInstaller
}> {
  const dir = await mkdtemp(join(tmpdir(), 'aishell-routes-'))
  const skillsDir = join(dir, 'skills')
  await mkdir(skillsDir, { recursive: true })
  const path = join(dir, 'INSTALLABLE_SKILLS.json')
  await writeFile(path, catalogText(), 'utf8')
  const catalog = new CatalogStore({ url: 'https://example.invalid/c.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
  const installer: SkillInstaller = {
    install: installImpl ?? (async () => ({ installed: true, upgradeable: false })),
    remove: removeImpl ?? (async () => ({ installed: false, upgradeable: false })),
  }
  const routes = createSkillRoutes({ catalog, installer, skillsDir })
  return { routes, dir, skillsDir, installer }
}

/** One GET Request against a route path. */
function getRequest(path: string): Request {
  return new Request(`${ORIGIN}${path}`)
}

/** One POST Request carrying a JSON body. */
function postRequest(path: string, body: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

/** The parsed JSON body of one response. */
async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>
}

describe('skill routes — list', () => {
  it('lists summaries with on-disk install state', async () => {
    const { routes, dir, skillsDir } = await makeRoutes()
    try {
      await mkdir(join(skillsDir, 'demo-skill'), { recursive: true })
      await writeFile(join(skillsDir, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
      const response = await routes.list(getRequest('/api/aishell/skills'))
      expect(response.status).toBe(200)
      expect(await bodyOf(response)).toEqual({
        skills: [{ name: 'demo-skill', description: 'Demo description.', installed: true, upgradeable: false }],
      })
      void dir
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('answers catalog-unavailable when the catalog cannot be read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-routes-'))
    const catalog = new CatalogStore({
      url: 'https://example.invalid/c.json',
      path: join(dir, 'missing.json'),
      refreshIntervalMs: 0,
      downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
      logger: silentLogger,
    })
    const installer: SkillInstaller = {
      install: async () => ({ installed: false, upgradeable: false }),
      remove: async () => ({ installed: false, upgradeable: false }),
    }
    const routes = createSkillRoutes({ catalog, installer, skillsDir: join(dir, 'skills') })
    const response = await routes.list(getRequest('/api/aishell/skills'))
    expect(response.status).toBe(503)
    expect(await bodyOf(response)).toMatchObject({ code: 'aishell-skills/catalog-unavailable' })
    await rm(dir, { recursive: true, force: true })
  })
})

describe('skill routes — detail', () => {
  it('returns frontmatter and the published SKILL.md', async () => {
    const { routes, dir } = await makeRoutes()
    try {
      const response = await routes.detail(getRequest('/api/aishell/skills/detail?skillName=demo-skill'))
      expect(response.status).toBe(200)
      expect(await bodyOf(response)).toEqual({
        name: 'demo-skill',
        description: 'Demo description.',
        installed: false,
        upgradeable: false,
        frontmatter: { description: 'Demo description.' },
        skillMd: '# demo body',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects names outside the skill-name grammar', async () => {
    const { routes, dir } = await makeRoutes()
    try {
      const response = await routes.detail(getRequest('/api/aishell/skills/detail?skillName=../escape'))
      expect(response.status).toBe(400)
      expect(await bodyOf(response)).toMatchObject({ code: 'aishell-skills/invalid-name' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('answers not-found for unknown skill names', async () => {
    const { routes, dir } = await makeRoutes()
    try {
      const response = await routes.detail(getRequest('/api/aishell/skills/detail?skillName=no-such-skill'))
      expect(response.status).toBe(404)
      expect(await bodyOf(response)).toMatchObject({ code: 'aishell-skills/not-found' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('skill routes — install/remove', () => {
  it('delegates to the engine and surfaces failures', async () => {
    const { routes, dir } = await makeRoutes(async () => {
      throw new Error('command failed (exit 3): registry unreachable')
    })
    try {
      const response = await routes.install(postRequest('/api/aishell/skills/install', { skillName: 'demo-skill' }))
      expect(response.status).toBe(500)
      expect(await bodyOf(response)).toMatchObject({
        code: 'aishell-skills/install-failed',
        error: 'skill "demo-skill": command failed (exit 3): registry unreachable',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('delegates to the engine and returns the outcome', async () => {
    const { routes, dir } = await makeRoutes(undefined, async () => ({ installed: false, upgradeable: true }))
    try {
      const response = await routes.remove(postRequest('/api/aishell/skills/remove', { skillName: 'demo-skill' }))
      expect(response.status).toBe(200)
      expect(await bodyOf(response)).toEqual({ installed: false, upgradeable: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a missing or malformed skillName body', async () => {
    const { routes, dir } = await makeRoutes()
    try {
      const missing = await routes.install(postRequest('/api/aishell/skills/install', { }))
      expect(missing.status).toBe(400)
      expect(await bodyOf(missing)).toMatchObject({ code: 'aishell-skills/invalid-name' })

      const malformed = await routes.install(postRequest('/api/aishell/skills/install', 'not json'))
      expect(malformed.status).toBe(400)

      const oversized = await routes.install(postRequest('/api/aishell/skills/install', { skillName: 'x'.repeat(5 * 1024) }))
      expect(oversized.status).toBe(400)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('passes the request signal to the engine', async () => {
    const seen: (AbortSignal | undefined)[] = []
    const { routes, dir } = await makeRoutes(async (_entry, signal) => {
      seen.push(signal)
      return { installed: true, upgradeable: false }
    })
    try {
      const controller = new AbortController()
      const response = await routes.install(new Request(`${ORIGIN}/api/aishell/skills/install`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ skillName: 'demo-skill' }),
        signal: controller.signal,
      }))
      expect(response.status).toBe(200)
      // undici re-exposes the constructor signal on the Request; the property
      // worth pinning is that a live, non-aborted signal reached the engine.
      expect(seen[0]).toBeInstanceOf(AbortSignal)
      expect(seen[0]?.aborted).toBe(false)
      const before = seen.length
      controller.abort()
      expect(seen[0]?.aborted).toBe(true)
      expect(seen.length).toBe(before)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never carries a catalog command string in a response body', async () => {
    const { routes, dir } = await makeRoutes()
    try {
      const bodies = [
        await (await routes.list(getRequest('/api/aishell/skills'))).text(),
        await (await routes.detail(getRequest('/api/aishell/skills/detail?skillName=demo-skill'))).text(),
        await (await routes.install(postRequest('/api/aishell/skills/install', { skillName: 'demo-skill' }))).text(),
        await (await routes.remove(postRequest('/api/aishell/skills/remove', { skillName: 'demo-skill' }))).text(),
      ]
      for (const text of bodies) {
        expect(text).not.toContain('install_cmd')
        expect(text).not.toContain('remove_cmd')
        expect(text).not.toContain('"npx"')
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('skill routes — refresh', () => {
  it('reports the refreshed entry count', async () => {
    const { routes, dir } = await makeRoutes()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(catalogText(), { status: 200 })))
    try {
      const response = await routes.refresh(postRequest('/api/aishell/skills/refresh', undefined))
      expect(response.status).toBe(200)
      expect(await bodyOf(response)).toEqual({ count: 1 })
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('answers catalog-unavailable when the refresh fails', async () => {
    const { routes, dir } = await makeRoutes()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('server exploded', { status: 500 })))
    try {
      const response = await routes.refresh(postRequest('/api/aishell/skills/refresh', undefined))
      expect(response.status).toBe(503)
      expect(await bodyOf(response)).toMatchObject({ code: 'aishell-skills/catalog-unavailable' })
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
