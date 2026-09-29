/**
 * Aggregate folder MD5, byte-for-byte compatible with the upstream generator.
 *
 * The `skill_folder_md5` values in `INSTALLABLE_SKILLS.json` are produced by a
 * Python script and mirrored by `FolderMD5` in openagent-go (`skill/fs/md5.go`);
 * this module is the TypeScript port of that exact algorithm:
 *
 * - `entries = [dirname]`, then per directory level (files first sorted, then
 *   subdirectories sorted): `entries += "relpath:md5(filebytes)"`.
 * - Sorting is byte-wise on entry names (`Buffer.compare`), matching Go's
 *   string comparison; the parent path does not participate, the folder's own
 *   name does.
 * - Symlinks and special entries (FIFOs, devices, sockets) are skipped rather
 *   than read or recursed.
 *
 * Parity is pinned by golden vectors in `tests/md5.spec.ts`, computed with the
 * Go implementation, and by an end-to-end check against the production catalog
 * (110/125 entries match at repo HEAD; the remainder are catalog-generation
 * lag, which is exactly what `upgradeable` reports).
 *
 * @module @huaweicloud/aishell-dsh-skill-manager/md5
 */

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import type { Dirent } from 'node:fs'

/**
 * Compute the aggregate MD5 of one skill folder.
 * @param dir - absolute path to the skill folder; the folder's base name participates in the digest.
 * @returns lowercase hex MD5 of the sorted `relpath:md5` entry lines.
 */
export async function folderMd5(dir: string): Promise<string> {
  const entries: string[] = [basename(dir)]
  await walkSorted(dir, dir, entries)
  return createHash('md5').update(entries.join('\n'), 'utf8').digest('hex')
}

/** Whether one directory entry is a symlink or special file the walk skips. */
function isSkippedEntry(entry: Dirent): boolean {
  return entry.isSymbolicLink()
    || entry.isFIFO()
    || entry.isSocket()
    || entry.isBlockDevice()
    || entry.isCharacterDevice()
}

/**
 * Recursively append `relpath:md5` lines for `dir`, files before subdirectories
 * at every level, both sorted byte-wise by name.
 * @param root - folder the relative paths are computed against.
 * @param dir - current directory being walked.
 * @param entries - accumulated entry lines, joined with `\n` by the caller.
 */
async function walkSorted(root: string, dir: string, entries: string[]): Promise<void> {
  const dirEntries = await readdir(dir, { withFileTypes: true })
  dirEntries.sort((a, b) =>
    Buffer.compare(Buffer.from(a.name, 'utf8'), Buffer.from(b.name, 'utf8')))

  const subdirs: Dirent[] = []
  for (const entry of dirEntries) {
    if (isSkippedEntry(entry)) continue
    if (entry.isDirectory()) {
      subdirs.push(entry)
      continue
    }
    const full = join(dir, entry.name)
    const rel = relative(root, full).split(sep).join('/')
    const data = await readFile(full)
    entries.push(`${rel}:${createHash('md5').update(data).digest('hex')}`)
  }

  for (const subdir of subdirs) {
    await walkSorted(root, join(dir, subdir.name), entries)
  }
}
