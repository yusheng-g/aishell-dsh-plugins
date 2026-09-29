import { describe, expect, it } from 'vitest'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { folderMd5 } from '../src/md5.ts'

/** Fresh fixture root for one test. */
async function fixtureDir(name: string): Promise<string> {
  const root = join(tmpdir(), `aishell-skill-manager-md5-${name}-${process.pid}-${Date.now()}`)
  await mkdir(root, { recursive: true })
  return root
}

/** Write a file with a directory ready. */
async function put(root: string, rel: string, content: string): Promise<void> {
  const path = join(root, rel)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

// Golden vectors were computed with openagent-go's FolderMD5 (skill/fs/md5.go)
// over byte-identical trees; the catalog's skill_folder_md5 values come from
// the same algorithm via the upstream Python generator.
describe('folderMd5 — upstream golden vectors', () => {
  it('matches the Go implementation on a nested tree', async () => {
    const root = await fixtureDir('alpha')
    const alpha = join(root, 'alpha')
    await put(alpha, 'SKILL.md', '# alpha skill\n')
    await put(alpha, 'b.txt', 'bbb\n')
    await put(alpha, 'notes/x.md', 'xxx\n')
    await put(alpha, 'notes/deep/y.md', 'yyyy\n')
    await put(alpha, 'zlast.md', 'z\n')
    expect(await folderMd5(alpha)).toBe('ee26e1a44cd7296b910991eecd17d4d0')
    await rm(root, { recursive: true, force: true })
  })

  it('hashes an empty folder to the MD5 of its own name', async () => {
    const root = await fixtureDir('empty')
    const empty = join(root, 'empty')
    await mkdir(empty, { recursive: true })
    expect(await folderMd5(empty)).toBe('a2e4822a98337283e39f7b60acf85ec9')
    await rm(root, { recursive: true, force: true })
  })

  it('sorts non-ASCII entry names byte-wise', async () => {
    const root = await fixtureDir('unicode')
    const unicode = join(root, 'unicode')
    await put(unicode, '中文.md', '你好\n')
    await put(unicode, 'a.md', 'a')
    expect(await folderMd5(unicode)).toBe('1f1f4f2cbfa8cf14a7d7c8a13762ba73')
    await rm(root, { recursive: true, force: true })
  })

  it('skips symlinks without reading or recursing them', async () => {
    const root = await fixtureDir('withlink')
    const withlink = join(root, 'withlink')
    await put(withlink, 'real.txt', 'real\n')
    await put(withlink, 'sub/inner.md', 'insub\n')
    await symlink('real.txt', join(withlink, 'link-file'))
    await symlink('sub', join(withlink, 'link-dir'))
    expect(await folderMd5(withlink)).toBe('bb1f0e7713196ddacb0fbf82b21fe311')
    await rm(root, { recursive: true, force: true })
  })

  it('changes when one file byte changes', async () => {
    const root = await fixtureDir('delta')
    const dir = join(root, 'delta')
    await put(dir, 'SKILL.md', 'one')
    const first = await folderMd5(dir)
    await put(dir, 'SKILL.md', 'onn')
    expect(await folderMd5(dir)).not.toBe(first)
    await rm(root, { recursive: true, force: true })
  })

  it('changes when the folder name changes', async () => {
    const root = await fixtureDir('rename')
    await put(join(root, 'one'), 'SKILL.md', 'same')
    await put(join(root, 'two'), 'SKILL.md', 'same')
    expect(await folderMd5(join(root, 'one'))).not.toBe(await folderMd5(join(root, 'two')))
    await rm(root, { recursive: true, force: true })
  })
})
