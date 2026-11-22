import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { x } from 'tar'
import { expect, it } from 'vitest'
import { prepareDynamicWorkflowCompatibility } from '../scripts/huaqing-cli/dynamic-workflow-compat.mjs'

it('builds the dynamic adapter from the immutable pinned CLI and refuses unknown inputs before mutation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hq-dynamic-compat-'))
  const lock = JSON.parse(await readFile('packages/huaqing-cli-dist/lock.json', 'utf8'))
  const archive = `packages/huaqing-cli-dist/huaqing-cli-${lock.version}.tgz`
  const sha = async path => createHash('sha256').update(await readFile(path)).digest('hex')
  try {
    await x({ file: archive, cwd: root, strip: 1, filter: path => path.startsWith('package/dist/') })
    const target = join(root, 'dist/providers/oa/workflow-resolve-form.js')
    const original = await readFile(target, 'utf8')
    const unrelated = join(root, 'dist/providers/oa/identity.js'), originalHash = await sha(unrelated)
    await writeFile(target, original + '\n// unknown change\n')
    await expect(prepareDynamicWorkflowCompatibility(root)).rejects.toThrow('exact pinned')
    expect(await sha(unrelated)).toBe(originalHash)
    await writeFile(target, original)
    await prepareDynamicWorkflowCompatibility(root)
    expect(await readFile(join(root, 'desktop/dynamic-workflow-policy.js'), 'utf8'))
      .toBe(await readFile('packages/hqharness-oa-cli/dynamic-workflow-policy.js', 'utf8'))
    expect(await sha(unrelated)).toBe(originalHash)
    expect(await sha(archive)).toBe(lock.sha256)
  } finally { await rm(root, { recursive: true, force: true }) }
})
