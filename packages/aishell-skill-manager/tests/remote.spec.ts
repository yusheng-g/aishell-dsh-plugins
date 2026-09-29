import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { CatalogStore } from '../src/catalog.ts'
import { AishellSkillsRemote } from '../src/remote.ts'
import type { SkillInstallEngine } from '../src/install.ts'

/** Silent logger for store construction in tests. */
const silentLogger = { warn: () => {} }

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

/** A remote over a temp catalog, a fake installer, and a temp skills dir. */
async function makeRemote(installImpl?: SkillInstallEngine['install'], removeImpl?: SkillInstallEngine['remove']): Promise<{
  remote: AishellSkillsRemote
  dir: string
  skillsDir: string
  installer: SkillInstallEngine
}> {
  const dir = await mkdtemp(join(tmpdir(), 'aishell-remote-'))
  const skillsDir = join(dir, 'skills')
  await mkdir(skillsDir, { recursive: true })
  const path = join(dir, 'INSTALLABLE_SKILLS.json')
  await writeFile(path, catalogText(), 'utf8')
  const catalog = new CatalogStore({ url: 'https://example.invalid/c.json', path, refreshIntervalMs: 0, logger: silentLogger })
  const installer = {
    install: installImpl ?? (async () => ({ installed: true, upgradeable: false })),
    remove: removeImpl ?? (async () => ({ installed: false, upgradeable: false })),
  } as SkillInstallEngine
  const ctx = new Context()
  const remote = new AishellSkillsRemote(ctx, { catalog, installer, skillsDir })
  return { remote, dir, skillsDir, installer }
}

const signal = new AbortController().signal

describe('AishellSkillsRemote', () => {
  it('lists summaries with on-disk install state', async () => {
    const { remote, dir, skillsDir } = await makeRemote()
    try {
      await mkdir(join(skillsDir, 'demo-skill'), { recursive: true })
      await writeFile(join(skillsDir, 'demo-skill', 'SKILL.md'), '# demo\n', 'utf8')
      const { skills } = await remote.list(signal)
      expect(skills).toEqual([
        { name: 'demo-skill', description: 'Demo description.', installed: true, upgradeable: false },
      ])
      void dir
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('detail returns frontmatter and the published SKILL.md', async () => {
    const { remote, dir } = await makeRemote()
    try {
      const detail = await remote.detail('demo-skill', signal)
      expect(detail).toEqual({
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
    const { remote, dir } = await makeRemote()
    try {
      await expect(remote.detail('../escape', signal)).rejects.toMatchObject({
        code: 'aishell-skills/invalid-name',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects unknown skill names', async () => {
    const { remote, dir } = await makeRemote()
    try {
      await expect(remote.detail('no-such-skill', signal)).rejects.toMatchObject({
        code: 'aishell-skills/not-found',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('installSkill delegates to the engine and surfaces failures as RemoteError', async () => {
    const { remote, dir } = await makeRemote(async () => {
      throw new Error('command failed (exit 3): registry unreachable')
    })
    try {
      await expect(remote.installSkill('demo-skill', signal)).rejects.toMatchObject({
        code: 'aishell-skills/install-failed',
        details: { name: 'demo-skill', reason: 'command failed (exit 3): registry unreachable' },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('removeSkill delegates to the engine and returns the outcome', async () => {
    const { remote, dir } = await makeRemote(undefined, async () => ({ installed: false, upgradeable: true }))
    try {
      expect(await remote.removeSkill('demo-skill', signal)).toEqual({ installed: false, upgradeable: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refresh reports the refreshed entry count', async () => {
    const { remote, dir } = await makeRemote()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(catalogText(), { status: 200 })))
    try {
      const { count } = await remote.refresh(signal)
      expect(count).toBe(1)
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('list fails with catalog-unavailable when the catalog cannot be read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-remote-'))
    const catalog = new CatalogStore({
      url: 'https://example.invalid/c.json',
      path: join(dir, 'missing.json'),
      refreshIntervalMs: 0,
      logger: silentLogger,
    })
    const installer = {} as SkillInstallEngine
    const remote = new AishellSkillsRemote(new Context(), { catalog, installer, skillsDir: join(dir, 'skills') })
    await expect(remote.list(signal)).rejects.toMatchObject({ code: 'aishell-skills/catalog-unavailable' })
    await rm(dir, { recursive: true, force: true })
  })
})
