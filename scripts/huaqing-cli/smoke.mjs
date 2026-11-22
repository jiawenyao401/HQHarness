import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const [bundle, expectedVersion, platform, arch] = process.argv.slice(2)
const manifestPath = join(bundle, 'package.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
assert.equal(manifest.name, '@huaqing/cli')
assert.equal(manifest.version, expectedVersion)
assert.ok(process.versions.electron, 'The OA CLI must run under the packaged Electron')
assert.equal(process.platform, platform)
assert.equal(process.arch, arch)

const app = join(dirname(bundle), 'app.asar')
let desktopEntry
if (existsSync(app)) {
  const host = createRequire(join(app, 'package.json'))
  const entry = host.resolve('hqharness-oa-cli')
  desktopEntry = entry
  assert.equal(entry, join(app, 'node_modules', 'hqharness-oa-cli', 'index.js'))
  const plugin = await import(pathToFileURL(entry).href)
  assert.equal(plugin.name, 'hqharness-oa-cli')
  assert.equal(typeof plugin.apply, 'function')
}

const require = createRequire(manifestPath)
for (const dependency of Object.keys(manifest.dependencies)) {
  const path = relative(join(bundle, 'node_modules'), require.resolve(dependency))
  assert.ok(path && !path.startsWith('..') && !isAbsolute(path), `Missing packaged dependency: ${dependency}`)
}
const Database = require('better-sqlite3')
const database = join(process.cwd(), 'oa CLI smoke.sqlite')
const writer = new Database(database)
try {
  writer.exec('CREATE TABLE receipts (id INTEGER); INSERT INTO receipts VALUES (42);')
} finally {
  writer.close()
}
const reader = new Database(database, { readonly: true })
try {
  assert.equal(reader.prepare('SELECT id FROM receipts').get().id, 42)
} finally {
  reader.close()
}
assert.equal(typeof require('@napi-rs/keyring').AsyncEntry, 'function', 'The packaged keyring binding must load')

const { runOperation } = await import(pathToFileURL(join(bundle, 'examples', 'node-process.mjs')).href)

async function cli(operation, input = {}, execution) {
  const result = await runOperation({ operation, input, execution })
  assert.equal(result.issue, null, `${operation} process issue: ${result.issue}`)
  assert.equal(result.exitCode, 0, `${operation} failed: ${result.envelope?.error?.code}`)
  return result.envelope.data
}

const info = await cli('system.info')
assert.deepEqual(info, { version: expectedVersion, node: process.version, platform: process.platform, arch: process.arch })
const skills = await cli('skills.list')
const upstreamById = new Map(skills.skills.map(skill => [skill.id, skill]))
const closure = new Set()
function expectSkill(id) {
  const skill = upstreamById.get(id)
  assert.ok(skill, `Missing upstream skill ${id}`)
  if (closure.has(skill.directory)) return
  closure.add(skill.directory)
  for (const dependency of skill.dependencies) expectSkill(dependency)
}
expectSkill('oa-workflow-travel-expense-reimbursement')
expectSkill('oa-workflow-commuting-expense-reimbursement')
const exported = join(bundle, 'oa-skills')
assert.deepEqual((await readdir(exported)).sort(), [...closure].sort())
const skillManifest = JSON.parse(await readFile(join(bundle, 'skills', 'manifest.json'), 'utf8'))
const workflowResult = await readFile(new URL('../../packages/hqharness-oa-cli/workflow-result.md', import.meta.url), 'utf8')
for (const directory of closure) {
  const root = join(exported, directory)
  const { references = [] } = skillManifest.skills.find(skill => skill.directory === directory)
  const paths = []
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue
    assert.ok(file.isFile())
    const path = join(file.parentPath, file.name)
    paths.push(relative(root, path))
    const original = join(bundle, 'skills', relative(exported, path))
    const originalBytes = await readFile(original)
    const expected = file.name === 'SKILL.md' && /^oa-workflow(?:-|$)/u.test(directory)
      ? Buffer.from(originalBytes.toString('utf8').trimEnd() + '\n' + workflowResult)
      : originalBytes
    assert.deepEqual(await readFile(path), expected, `Modified exported Skill file: ${path}`)
  }
  assert.deepEqual(paths.sort(), ['SKILL.md', ...references.map(file => join('references', file))].sort())
}
const preview = await cli('oa.expense.draft', {
  mode: 'incomplete',
  travelerName: 'Synthetic traveler',
  applicationDate: '2026-11-07',
  reason: 'Synthetic purpose',
  destination: 'Synthetic destination',
  travelDates: { start: '2026-05-18', end: '2026-05-21' },
  materials: []
}, { dryRun: true })
assert.equal(preview.dryRun, true)
assert.equal(preview.execution, null)

if (desktopEntry) {
  const pluginRoot = dirname(desktopEntry)
  const { searchHomeCities } = await import(pathToFileURL(join(bundle, 'dist/providers/oa/home-city.js')).href)
  const { optionId, content } = searchHomeCities({ query: '北京市', limit: 1 }).items[0]
  const result = await runOperation({
    cliPath: join(pluginRoot, 'cli-entry.js'), operation: 'oa.expense.draft.fill',
    env: { ...process.env, HUAQING_DESKTOP_CLI_ROOT: bundle }, execution: { dryRun: true },
    input: { targetRequestId: '10001', expectedRevision: 'a'.repeat(64), travelerId: '1001', expectedTotal: '1.00',
      payments: [{ payee: 'Synthetic', bank: 'Synthetic bank', account: 'SYNTHETIC', amount: '1.00' }],
      days: [{ date: '2026-11-01', departureTime: '2026-11-01 00', arrivalTime: '2026-11-01 00', origin: { optionId, content }, destination: { optionId, content },
        transport: 'Synthetic', note: 'Synthetic date placeholder', subsidy: { amount: '0.00', policyBasis: 'Synthetic no subsidy' } }],
      invoices: [{ number: '26317000000000000017', date: '2026-11-01', buyer: 'Synthetic', totalAmount: '1.00', claimedAmount: '1.00', description: 'Synthetic', category: 'transport', allocations: [{ date: '2026-11-01', amount: '1.00' }] }]
    }
  })
  assert.equal(result.issue, null)
  assert.equal(result.exitCode, 0, JSON.stringify(result.envelope?.error))
  assert.equal(result.envelope.data.dryRun, true)
  assert.equal(result.envelope.data.draftFieldsSaved, false)

  // Exercise the real PDF worker and native canvas from app.asar, including scans.
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>', '<< /Length 0 >>\nstream\n\nendstream']
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => { const offset = Buffer.byteLength(pdf); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; return offset })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const cwd = await realpath(process.cwd()), material = join(cwd, 'synthetic-scan.pdf')
  await writeFile(material, pdf)
  const { readMaterial } = await import(pathToFileURL(join(pluginRoot, 'material-reader.js')).href)
  let image
  const parsed = await readMaterial({ sandboxPolicy: { resolve: () => ({ workspaceRoot: cwd }) },
    get: () => ({ saveImage: async value => { image = value.data; return { attachmentId: 'synthetic-image' } } })
  }, { agent: { session: { header: { cwd }, snapshotEvents: () => [] } }, signal: AbortSignal.timeout(30000) }, 'materials.read', { path: material })
  assert.equal(parsed.pages[0].needsVisualRead, true)
  assert.equal(image.subarray(1, 4).toString(), 'PNG')
}
