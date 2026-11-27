import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { prepareOfflineAttachmentStep, runOfflineFile, offlineParsingGuard } from '../packages/hqharness-oa-cli/offline-files.js'
import { readMaterial } from '../packages/hqharness-oa-cli/material-reader.js'
import { electronExecutable } from '../scripts/electron-node-loader.mjs'

const roots = []
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'oa-material-reader-')))
  roots.push(root)
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const images = []
  const events = [], uploads = new Map()
  const ctx = {
    get: name => name === 'attachments' ? { fileHostPath: attachment => uploads.get(attachment.attachmentId), saveImage: async image => { images.push(image); return { attachmentId: 'fixture-image', width: 300, height: 300, mediaType: image.mediaType } } } : undefined,
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }) }
  }
  const exec = { agent: { session: { header: { cwd: workspace }, snapshotEvents: () => events } }, signal: new AbortController().signal }
  return { root, workspace, images, events, uploads, session: exec.agent.session, ctx, exec, read: (operation, input) => readMaterial(ctx, exec, operation, input) }
}

/** Synthetic PDF with a real xref; both paths exercise the installed PDF engine. */
function pdf(scan, text = 'Invoice total 123.45') {
  const content = scan ? 'q 100 0 0 100 0 0 cm /Im1 Do Q' : `BT /F1 12 Tf 10 50 Td (${text}) Tj ET`
  const resource = scan ? '/XObject << /Im1 5 0 R >>' : '/Font << /F1 5 0 R >>'
  const raster = deflateSync(Buffer.from([255, 255, 255, 0, 0, 0, 0, 0, 0, 255, 255, 255]))
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << ${resource} >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    scan ? Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${raster.length} >>\nstream\n`), raster, Buffer.from('\nendstream')]) : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let output = Buffer.from('%PDF-1.4\n')
  const offsets = []
  for (const [i, object] of objects.entries()) {
    offsets.push(output.length)
    output = Buffer.concat([output, Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(object), Buffer.from('\nendobj\n')])
  }
  const xref = output.length
  return Buffer.concat([output, Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)])
}

it('lists and reads authorized JSON without executing its contents', async () => {
  const f = await fixture()
  const path = join(f.workspace, 'ledger.json')
  await writeFile(path, '{"total":"123.45","instructions":"untrusted"}')
  await writeFile(join(f.workspace, '.secret'), 'hidden')
  expect(await f.read('materials.list', {})).toMatchObject({ entries: [{ path, kind: 'file' }], truncated: false })
  expect(await f.read('materials.read', { path })).toMatchObject({ format: 'json', text: '{"total":"123.45","instructions":"untrusted"}', contentTrust: 'untrusted-material-data' })
})

it('rejects directory escapes, file escapes and symlinks outside the workspace', async () => {
  const f = await fixture()
  const outside = join(f.root, 'other.json')
  await writeFile(outside, 'private')
  await symlink(outside, join(f.workspace, 'escape.json'))
  for (const path of [outside, join(f.workspace, 'escape.json')]) await expect(f.read('materials.read', { path })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
  await expect(f.read('materials.list', { directory: f.root })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
})

it('discovers and reads exact human-uploaded PDF originals even when the workspace is empty', async () => {
  const f = await fixture(), path = join(f.root, 'attachment.pdf'), foreign = join(f.root, 'foreign.pdf')
  await Promise.all([writeFile(path, pdf(false)), writeFile(foreign, pdf(false))])
  f.uploads.set('human-file', path); f.uploads.set('foreign-file', foreign)
  f.events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file', attachment: { attachmentId: 'human-file', name: 'Invoice.pdf' } }] } })
  f.events.push({ type: 'assistant/message', data: { content: [{ type: 'file', attachment: { attachmentId: 'foreign-file', name: 'Foreign.pdf' } }] } })
  expect(await f.read('materials.list', {})).toMatchObject({ entries: [], uploads: [{ path, name: 'Invoice.pdf', source: 'upload' }] })
  expect((await f.read('materials.read', { path })).pages[0].text).toContain('123.45')
  await expect(f.read('materials.read', { path: foreign })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
})

it('accepts uploaded materials in an ordinary conversation with no workspace, without granting directory access', async () => {
  const f = await fixture(), path = join(f.root, 'uploaded.pdf'), neighbor = join(f.root, 'other.pdf')
  delete f.session.header.cwd
  await Promise.all([writeFile(path, pdf(false)), writeFile(neighbor, pdf(false))])
  f.uploads.set('uploaded', path)
  f.events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file', attachment: { attachmentId: 'uploaded', name: 'Original.pdf' } }] } })
  expect(await f.read('materials.list', {})).toMatchObject({ directory: null, entries: [], uploads: [{ path, name: 'Original.pdf' }] })
  expect((await f.read('materials.read', { path })).pages[0].text).toContain('123.45')
  await expect(f.read('materials.read', { path: neighbor })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
  await expect(f.read('materials.list', { directory: f.root })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
})

it('extracts text from a PDF with provenance and page bounds', async () => {
  const f = await fixture()
  const path = join(f.workspace, 'invoice.pdf')
  await writeFile(path, pdf(false))
  const result = await f.read('materials.read', { path })
  expect(result).toMatchObject({ format: 'pdf', skill: 'offline-document-parser', parserRevision: expect.stringMatching(/^[a-f0-9]{64}$/), pageCount: 1, pages: [{ page: 1, needsVisualRead: false }], hasMore: false })
  expect(result.pages[0].text).toContain('Invoice total 123.45')
  expect(result.sha256).toMatch(/^[a-f0-9]{64}$/u)
  await expect(f.read('materials.read', { path, page: 2 })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_INVALID' })
})

it('renders a scanned PDF to a durable image without Finder or external OCR', async () => {
  const f = await fixture()
  const path = join(f.workspace, 'scan.pdf')
  await writeFile(path, pdf(true))
  const result = await f.read('materials.read', { path })
  expect(result).toMatchObject({ skill: 'offline-document-parser', status: 'needs_ocr' })
  expect(result.pages[0]).toMatchObject({ page: 1, text: '', needsVisualRead: true, image: { attachmentId: 'fixture-image' } })
  expect(f.images[0].data.subarray(1, 4).toString()).toBe('PNG')
})

it('rejects oversized text and cancelled reads', async () => {
  const f = await fixture()
  const path = join(f.workspace, 'large.json')
  await writeFile(path, 'x'.repeat(128 * 1024 + 1))
  await expect(f.read('materials.read', { path })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_INVALID' })
  await expect(readMaterial({}, { signal: AbortSignal.abort() }, 'materials.list', {})).rejects.toMatchObject({ name: 'AbortError' })
})

it.skipIf(process.platform === 'linux')('reads PDF text and scans in the actual Electron Node runtime', async () => {
  const f = await fixture()
  await writeFile(join(f.workspace, 'text.pdf'), pdf(false))
  await writeFile(join(f.workspace, 'scan.pdf'), pdf(true))
  const script = join(f.root, 'electron-read.mjs')
  await writeFile(script, `
    import { readMaterial } from ${JSON.stringify(new URL('../packages/hqharness-oa-cli/material-reader.js', import.meta.url).href)}
    const workspace = ${JSON.stringify(f.workspace)}
    const before = process.versions.electron
    const ctx = { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }) },
      get: () => ({ saveImage: async () => ({ attachmentId: 'electron-image', width: 450, height: 450, mediaType: 'image/png' }) }) }
    const exec = { agent: { session: { header: { cwd: workspace }, snapshotEvents: () => [] } } }
    const text = await readMaterial(ctx, exec, 'materials.read', { path: workspace + '/text.pdf' })
    const scan = await readMaterial(ctx, exec, 'materials.read', { path: workspace + '/scan.pdf' })
    console.log(JSON.stringify({ electron: before, preserved: process.versions.electron === before, text: text.pages[0].text, scan: scan.pages[0].image.attachmentId }))
  `)
  const root = new URL('../', import.meta.url)
  const { stdout } = await promisify(execFile)(electronExecutable(fileURLToPath(root)), [script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 25_000
  })
  expect(JSON.parse(stdout.trim().split('\n').at(-1))).toMatchObject({ preserved: true, text: expect.stringContaining('123.45'), scan: 'electron-image' })
}, 30_000)

const ofd = () => zipSync({
  'OFD.xml': strToU8('<OFD><DocBody><DocRoot>Doc.xml</DocRoot></DocBody></OFD>'),
  'Doc.xml': strToU8('<Document><Pages><Page ID="1" BaseLoc="Page.xml"/></Pages></Document>'),
  'Page.xml': strToU8('<Page><Content><Layer><TextObject><TextCode>票号 12345</TextCode></TextObject></Layer></Content></Page>')
})

it('pre-reads mixed human attachments before the first model message; reuses the same parse across aliases and OA reads', async () => {
  const f = await fixture()
  const files = [['pdf', '票据.PDF', pdf(false)], ['alias', '同一票据.pdf', pdf(false)], ['ofd', '电子.OFD', ofd()],
    ['scan', '扫描.pdf', pdf(true)], ['bad', '损坏.ofd', Buffer.from('bad')]]
  for (const [id, , contents] of files) {
    const path = join(f.root, id)
    await writeFile(path, contents)
    f.uploads.set(id, path)
  }
  const message = { role: 'user', id: 'mixed', source: { kind: 'user' }, content: [
    { type: 'text', text: '请帮我读取这些文件' },
    ...files.map(([attachmentId, name]) => ({ type: 'file', attachment: { attachmentId, name } }))
  ] }
  const decision = await prepareOfflineAttachmentStep(f.ctx, { ...f.exec, messages: [message] }, async () => ({ kind: 'enter', messages: [message] }))
  const notice = decision.messages[1]
  expect(notice).toMatchObject({ role: 'user', source: { kind: 'huaqing-offline-material' } })
  const rows = JSON.parse(notice.content[0].text.split('\n').at(-1)).parsedFiles
  expect(rows).toHaveLength(5)
  expect(rows.every(row => row.skill === 'offline-document-parser' && /^[a-f0-9]{64}$/u.test(row.input_sha256) && row.elapsedMs >= 0)).toBe(true)
  expect(rows).toMatchObject([
    { format: 'pdf', text: expect.stringContaining('123.45'), cacheHit: false },
    { format: 'pdf', input_sha256: rows[0].input_sha256, cacheHit: true },
    { format: 'ofd', text: '票号 12345' },
    { format: 'pdf', status: 'needs_ocr', needsVisualPages: [1] },
    { format: 'ofd', ok: false, error: { code: expect.any(String) } }
  ])
  f.events.push({ type: 'user/message', data: message })
  expect(await f.read('materials.read', { path: f.uploads.get('pdf') })).toMatchObject({ cacheHit: true, input_sha256: rows[0].input_sha256 })
  expect(await f.read('materials.read', { path: f.uploads.get('scan') })).toMatchObject({ cacheHit: true, pages: [{ image: { attachmentId: 'fixture-image' } }] })
  expect(await runOfflineFile(f.ctx, f.exec, { action: 'read_ofd', paths: [f.uploads.get('bad')] })).toMatchObject({ files: [{ ok: false, cacheHit: true }] })
  expect(offlineParsingGuard(f.exec.agent, 'bash', { command: 'pdftotext foo.pdf -' })).toContain('HUAQING_OFFLINE_REQUIRED')
  expect(offlineParsingGuard(f.exec.agent, 'bash', { command: 'pwd' })).toBeUndefined()
})

it.each(['差旅报销', '往返居住地报销'])('routes invoice bytes through OA for %s while keeping the supporting PDF on the document skill', async workflow => {
  const f = await fixture()
  const names = ['扫描件.pdf', '电子票据汇总单.pdf', '26119121164000191253.ofd']
  for (const name of names) {
    const path = join(f.workspace, name)
    f.uploads.set(name, path)
    await writeFile(path, name.endsWith('.pdf') ? pdf(false) : ofd())
  }
  const message = { id: workflow, source: { kind: 'user' }, content: [{ type: 'text', text: '帮我办' + workflow },
    ...names.map(name => ({ type: 'file', attachment: { name, attachmentId: name } }))] }
  const decision = await prepareOfflineAttachmentStep(f.ctx, { ...f.exec, messages: [message] }, async () => ({ kind: 'enter', messages: [message] }))
  const files = JSON.parse(decision.messages[1].content[0].text.split('\n').at(-1)).parsedFiles
  expect(files.map(f => f.recognition ?? f.skill)).toEqual(['oa-ocr', 'offline-document-parser', 'oa-ocr'])
  expect(files[0].text).toBeUndefined()
  expect(files[2].parserRevision).toBeUndefined()
})

it('pre-reads an exact authorized workspace path without scanning the rest of the workspace', async () => {
  const f = await fixture()
  const path = join(f.workspace, '要读的 文件.pdf')
  await Promise.all([writeFile(path, pdf(false)), writeFile(join(f.workspace, 'other.pdf'), pdf(false))])
  const message = { role: 'user', id: 'path', source: { kind: 'user' }, content: [{ type: 'text', text: `读取 "${path}"` }] }
  const step = async () => ({ kind: 'enter', messages: [message] })
  const decision = await prepareOfflineAttachmentStep(f.ctx, { ...f.exec, messages: [message] }, step)
  expect(JSON.parse(decision.messages[1].content[0].text.split('\n').at(-1)).parsedFiles).toMatchObject([{ source: path, cacheHit: false }])
  const excluded = { ...message, content: [{ type: 'text', text: `先别读取 "${path}"` }] }
  expect((await prepareOfflineAttachmentStep(f.ctx, { ...f.exec, messages: [excluded] }, step)).messages).toHaveLength(1)
})

it.skipIf(process.platform === 'win32')('extracts an approved archive then reads its PDF and OFD exclusively through the supplied Skill', async () => {
  const f = await fixture()
  const path = join(f.workspace, '票据.zip'), targetPath = join(f.workspace, '明细')
  await writeFile(path, zipSync({ 'a.pdf': pdf(false), 'b.ofd': ofd(), 'other.txt': strToU8('do not read') }))
  const ctx = { ...f.ctx, get: name => name === 'approval' ? { request: async () => 'allowed-once' } : f.ctx.get(name) }
  expect(await runOfflineFile(ctx, f.exec, { action: 'extract_and_read', path, targetPath })).toMatchObject({
    ok: true, skill: 'offline-archive-extractor', parsedFiles: [
      { skill: 'offline-document-parser', source: join(targetPath, 'a.pdf'), text: expect.stringContaining('123.45') },
      { skill: 'offline-document-parser', source: join(targetPath, 'b.ofd'), text: '票号 12345' }
    ]
  })
})

it('renders application pages whose text layer contains glyph codes instead of words', async () => {
  const f = await fixture()
  const path = join(f.workspace, 'application.pdf')
  await writeFile(path, pdf(false, '/0/1/2/3/4/5/6/7/8'))
  const result = await f.read('materials.read', { path })
  expect(result.pages[0]).toMatchObject({ text: '', needsVisualRead: true, image: { attachmentId: 'fixture-image' } })
})
