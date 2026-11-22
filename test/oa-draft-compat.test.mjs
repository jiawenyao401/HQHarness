import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { x } from 'tar'
import { expect, it } from 'vitest'
import { prepareDraftFillCompatibility, draftFillResourceHash } from '../scripts/huaqing-cli/draft-fill-compat.mjs'

it('replays the pinned compatibility seam from the immutable vendor archive and refuses modified inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hq-oa-compat-'))
  try {
    const lock = JSON.parse(await readFile('packages/huaqing-cli-dist/lock.json', 'utf8'))
    const archive = `packages/huaqing-cli-dist/huaqing-cli-${lock.version}.tgz`
    await x({ file: archive, cwd: root, strip: 1, filter: path => path === 'package/dist/providers/oa/resource-state.js' })
    const target = join(root, 'dist/providers/oa/resource-state.js')
    const before = await readFile(target, 'utf8')
    await prepareDraftFillCompatibility(root)
    const prepared = await readFile(target, 'utf8')
    expect(createHash('sha256').update(prepared).digest('hex')).toBe(draftFillResourceHash)
    await prepareDraftFillCompatibility(root)
    expect(await readFile(target, 'utf8')).toBe(prepared)
    await writeFile(target, before + '\n// unknown changes\n')
    await expect(prepareDraftFillCompatibility(root)).rejects.toThrow('exact pinned')
    expect(await readFile(target, 'utf8')).toBe(before + '\n// unknown changes\n')
    expect(createHash('sha256').update(await readFile(archive)).digest('hex')).toBe(lock.sha256)
  } finally { await rm(root, { recursive: true, force: true }) }
})
