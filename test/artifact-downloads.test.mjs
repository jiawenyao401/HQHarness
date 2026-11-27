import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

const source = await readFile(new URL('../node_modules/@deepseek-ai/dsh-client-ui-deliverables/lib/client.js', import.meta.url), 'utf8')
const helper = source.slice(source.indexOf('\t\tfunction artifactZip('), source.indexOf('\t\tfunction ArtifactDownload('))
function load(fetch) {
  return new Function('fetch', 'basename', 'resolveWorkspacePath', `${helper}; return {artifactZip, readArtifactDownloads}`)(
    fetch, (path) => path.split(/[\\/]/).at(-1), (cwd, path) => path.startsWith('/') ? path : `${cwd}/${path}`)
}

test('ZIP round-trips original bytes and UTF-8 names, preserving duplicate names in separate folders', async () => {
  const files = [
    {name: '股东协议 批注版.docx', bytes: new Uint8Array([80,75,0,255,128])},
    {name: '协议.pdf', bytes: new TextEncoder().encode('%PDF-1.7')},
    {name: '协议.pdf', bytes: new Uint8Array()},
  ]
  const blob = load().artifactZip(files)
  const decoded = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  assert.deepEqual(Object.keys(decoded), ['股东协议 批注版.docx', '协议.pdf', '3/协议.pdf'])
  assert.deepEqual(Object.values(decoded), files.map(file => file.bytes))
  assert.equal(blob.type, 'application/zip')
})

test('reads the same authenticated preview route, preserving binary bytes and original basename', async () => {
  const calls = [], controller = new AbortController()
  const {readArtifactDownloads} = load(async (url, options) => {
    calls.push({url, options})
    return new Response(new Uint8Array([0,255,1]))
  })
  const files = await readArtifactDownloads([{path:'文件 #1?.docx'}, {path:'/other/合同.pdf'}], '/workspace', controller.signal)
  assert.equal(calls[0].url, 'api/file?path=%2Fworkspace%2F%E6%96%87%E4%BB%B6+%231%3F.docx')
  assert.equal(calls[1].url, 'api/file?path=%2Fother%2F%E5%90%88%E5%90%8C.pdf')
  assert.equal(calls[0].options.signal, controller.signal)
  assert.equal(calls[0].options.credentials, 'same-origin')
  assert.deepEqual(files[0], {name:'文件 #1?.docx', bytes: new Uint8Array([0,255,1])})
})

for (const status of [401,403,404,413,500]) {
  test(`HTTP ${status} fails the entire batch instead of downloading an error document`, async () => {
    let count = 0
    const {readArtifactDownloads} = load(async () => { count++; return new Response('failure', {status}) })
    await assert.rejects(readArtifactDownloads([{path:'a'}, {path:'b'}], '/workspace'), new RegExp(`HTTP ${status}`))
    assert.equal(count, 1)
  })
}
test('cancellation propagates to the caller', async () => {
  const {readArtifactDownloads} = load(async () => { throw new DOMException('Aborted','AbortError') })
  await assert.rejects(readArtifactDownloads([{path:'a'}], '/workspace'), {name:'AbortError'})
})
