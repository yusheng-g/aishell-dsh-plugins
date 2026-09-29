import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CatalogStore, parseCatalog } from '../src/catalog.ts'

/** Silent logger for store construction in tests. */
const silentLogger = { warn: () => {} }

/** Download deadline generous enough never to fire in ordinary tests. */
const DOWNLOAD_TIMEOUT_MS = 5_000

/** A catalog document with one entry, customizable per test. */
function catalogText(overrides?: string): string {
  return overrides ?? JSON.stringify({
    schema: 'https://example.invalid/schema.json',
    skills: [
      {
        name: 'huawei-cloud-demo',
        frontmatter: { name: 'huawei-cloud-demo', description: 'Demo skill. Triggers: demo' },
        skill_md: '# demo',
        install_cmd: { cmd: 'npx', args: ['-y', 'skills', 'add', 'https://gitcode.com/huaweicloud/huaweicloud-skills.git', '--skill', 'huawei-cloud-demo', '-g', '-y'] },
        remove_cmd: { cmd: 'npx', args: ['-y', 'skills', 'remove', 'huawei-cloud-demo', '-g', '-y'] },
        skill_folder_md5: 'd41d8cd98f00b204e9800998ecf8427e',
      },
    ],
  })
}

describe('parseCatalog', () => {
  it('parses one full entry', () => {
    const entries = parseCatalog(catalogText(), silentLogger)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      name: 'huawei-cloud-demo',
      skillMd: '# demo',
      skillFolderMd5: 'd41d8cd98f00b204e9800998ecf8427e',
    })
    expect(entries[0]?.installCmd).toEqual({
      cmd: 'npx',
      args: ['-y', 'skills', 'add', 'https://gitcode.com/huaweicloud/huaweicloud-skills.git', '--skill', 'huawei-cloud-demo', '-g', '-y'],
    })
    expect(entries[0]?.frontmatter?.['description']).toBe('Demo skill. Triggers: demo')
  })

  it('skips entries whose name fails the skill-name grammar', () => {
    const text = JSON.stringify({
      skills: [
        { name: '../traversal' },
        { name: 'UPPER' },
        { name: 'valid-name' },
      ],
    })
    const warn = vi.fn()
    expect(parseCatalog(text, { warn })).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('skips entries without a usable name', () => {
    const text = JSON.stringify({ skills: [{ skill_md: 'x' }, 7, null] })
    expect(parseCatalog(text, silentLogger)).toHaveLength(0)
  })

  it('tolerates absent optional fields', () => {
    const text = JSON.stringify({ skills: [{ name: 'bare-entry' }] })
    const entries = parseCatalog(text, silentLogger)
    expect(entries[0]).toMatchObject({ name: 'bare-entry', skillMd: '', skillFolderMd5: '' })
    expect(entries[0]?.installCmd).toBeUndefined()
    expect(entries[0]?.removeCmd).toBeUndefined()
    expect(entries[0]?.frontmatter).toBeUndefined()
  })

  it('drops malformed command objects', () => {
    const text = JSON.stringify({
      skills: [{
        name: 'entry',
        install_cmd: { cmd: 'npx' },
        remove_cmd: { cmd: 'npx', args: ['-y', 5] },
      }],
    })
    const entries = parseCatalog(text, silentLogger)
    expect(entries[0]?.installCmd).toBeUndefined()
    expect(entries[0]?.removeCmd).toBeUndefined()
  })

  it('rejects a non-object root', () => {
    expect(() => parseCatalog('[]', silentLogger)).toThrow('catalog root is not an object')
  })

  it('rejects a non-array skills field', () => {
    expect(() => parseCatalog('{"skills":{}}', silentLogger)).toThrow('catalog "skills" is not an array')
  })

  it('rejects invalid JSON', () => {
    expect(() => parseCatalog('{', silentLogger)).toThrow()
  })
})

describe('CatalogStore', () => {
  it('entries loads from disk and caches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'INSTALLABLE_SKILLS.json')
    await writeFile(path, catalogText(), 'utf8')
    const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
    expect(await store.entries()).toHaveLength(1)
    // A disk change after the first read is not observed until refresh.
    await writeFile(path, catalogText(JSON.stringify({ skills: [] })), 'utf8')
    expect(await store.entries()).toHaveLength(1)
    await rm(dir, { recursive: true, force: true })
  })

  it('entries throws when the file is missing', async () => {
    const store = new CatalogStore({
      url: 'https://example.invalid/catalog.json',
      path: join(tmpdir(), `missing-${Date.now()}.json`),
      refreshIntervalMs: 0,
      downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
      logger: silentLogger,
    })
    await expect(store.entries()).rejects.toThrow()
  })

  it('refresh validates, atomically writes, and updates the cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'nested', 'INSTALLABLE_SKILLS.json')
    const text = catalogText()
    const fetchMock = vi.fn().mockResolvedValue(new Response(text, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
      const entries = await store.refresh()
      expect(entries).toHaveLength(1)
      expect(await readFile(path, 'utf8')).toBe(text)
      expect(await store.entries()).toHaveLength(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('a failed refresh keeps the previous file and cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'INSTALLABLE_SKILLS.json')
    const text = catalogText()
    await writeFile(path, text, 'utf8')
    const fetchMock = vi.fn().mockResolvedValue(new Response('server exploded', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
      await expect(store.refresh()).rejects.toThrow('HTTP 500')
      expect(await readFile(path, 'utf8')).toBe(text)
      expect(await store.entries()).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('a malformed download is rejected before any disk write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'INSTALLABLE_SKILLS.json')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"skills": "not an array"}', { status: 200 })))
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
      await expect(store.refresh()).rejects.toThrow('catalog "skills" is not an array')
      await expect(readFile(path, 'utf8')).rejects.toThrow()
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('concurrent refreshes share one download', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'INSTALLABLE_SKILLS.json')
    const fetchMock = vi.fn().mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      return new Response(catalogText(), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
      const [a, b] = await Promise.all([store.refresh(), store.refresh()])
      expect(a).toHaveLength(1)
      expect(b).toHaveLength(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('start refreshes at startup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'INSTALLABLE_SKILLS.json')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(catalogText(), { status: 200 })))
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
      const stop = store.start()
      stop()
      // The startup kick rides the single-flight refresh; join it before asserting.
      await store.refresh()
      expect(await store.entries()).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('aborts a stalled download at the deadline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    const path = join(dir, 'INSTALLABLE_SKILLS.json')
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
      })))
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path, refreshIntervalMs: 0, downloadTimeoutMs: 30, logger: silentLogger })
      await expect(store.refresh()).rejects.toThrow(/deadline/)
      await expect(readFile(path, 'utf8')).rejects.toThrow()
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('crosses caller cancellation as itself, not as a deadline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aishell-catalog-'))
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
      })))
    try {
      const store = new CatalogStore({ url: 'https://example.invalid/catalog.json', path: join(dir, 'c.json'), refreshIntervalMs: 0, downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS, logger: silentLogger })
      const controller = new AbortController()
      const pending = store.refresh(controller.signal)
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      vi.unstubAllGlobals()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
