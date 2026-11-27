import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const source = await readFile(new URL('../node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js', import.meta.url), 'utf8')
const helper = source.slice(source.indexOf('\t\tasync function readUploadedFileDownload('), source.indexOf('\t\t/** Separate preview and download'))
function load(fetch, globals = {}) {
  return new Function('fetch', 'isAbsoluteWorkspacePath', 'document', 'URL', 'setTimeout', `${helper};return {readUploadedFileDownload,saveUploadedFileDownload}`)(fetch, path => path.startsWith('/'), globals.document, globals.URL, globals.setTimeout)
}
const file = { path: '/data/attachments/餐饮 #?.pdf', name: '餐饮 #?.pdf', bytes: 4 }
const resolve = value => Response.json({ ok: true, value })
test('download authorizes the session reference then reads original binary and name', async () => {
  const calls = [], signal = new AbortController().signal
  const api = load(async (url, options) => {
    calls.push({ url, options })
    return calls.length === 1 ? resolve(file) : new Response(new Uint8Array([0,255,128,3]))
  })
  const result = await api.readUploadedFileDownload('session/a', 'sha256:123', signal)
  assert.equal(result.name, file.name)
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), new Uint8Array([0,255,128,3]))
  assert.equal(calls[0].url, 'api/session/fileHostPath?sessionId=session%2Fa&attachmentId=sha256%3A123')
  assert.equal(new URL(calls[1].url, 'https://example.test/sub/').searchParams.get('path'), file.path)
  assert.ok(calls.every(call => call.options.credentials === 'same-origin' && call.options.signal === signal))
})
for (const status of [401,403,404,413,500]) test(`HTTP ${status} never produces a download`, async () => {
  let calls = 0
  const api = load(async () => ++calls === 1 ? resolve(file) : new Response('error document', { status }))
  await assert.rejects(api.saveUploadedFileDownload('s','a'), new RegExp(`HTTP ${status}`))
})
test('denied or invalid session reference stops before reading any file', async () => {
  for (const value of [{ok:false,error:{code:'ATTACHMENT_NOT_REFERENCED'}}, {ok:true,value:{...file,path:'relative'}}]) {
    let calls = 0
    await assert.rejects(load(async () => { calls++; return Response.json(value) }).readUploadedFileDownload('s','a'))
    assert.equal(calls,1)
  }
})
test('size mismatch and cancellation cannot save partial bytes', async () => {
  let calls = 0
  await assert.rejects(load(async () => ++calls === 1 ? resolve(file) : new Response('bad')).saveUploadedFileDownload('s','a'), /FILE_SIZE_MISMATCH/)
  const controller = new AbortController(); calls = 0
  const api = load(async () => { if (++calls === 1) return resolve(file); controller.abort(); return new Response('1234') })
  await assert.rejects(api.saveUploadedFileDownload('s','a',controller.signal), {name:'AbortError'})
})
test('successful download preserves filename and revokes its object URL', async () => {
  let calls = 0, clicked = 0, removed = 0, revoked
  const link = {click() { clicked++ }, remove() {removed++}}
  const api = load(async () => ++calls === 1 ? resolve(file) : new Response('1234'), {
    document: {createElement: () => link, body:{appendChild() {}}},
    URL:{createObjectURL: () => 'blob:test', revokeObjectURL: url => {revoked=url}}, setTimeout: fn => fn()
  })
  await api.saveUploadedFileDownload('s','a')
  assert.equal(link.download,file.name);assert.equal(link.href,'blob:test');assert.equal(clicked,1);assert.equal(removed,1);assert.equal(revoked,'blob:test')
})
function cardHarness(open) {
  const component = source.slice(source.indexOf('\t\tfunction UploadedMessageFile('), source.indexOf('\t\t/** Right-aligned bubble'))
  let index = 0, mounted = false, cleanup
  const state = []
  const react = {
    useState(initial) { const n = index++; if (!(n in state)) state[n] = initial; return [state[n], value => { state[n] = value }] },
    useRef(current) { const n = index++; return state[n] ??= {current} },
    useEffect(fn) { if (!mounted) cleanup = fn() }
  }
  const jsx = (type, props) => ({type,props})
  const renderCard = new Function('react','react_jsx_runtime','_deepseek_ai_dsh_client_ui_primitives','MessageItem_module_css_default',`${component}; return UploadedMessageFile`)(react,{jsx,jsxs:jsx},{fileExtension:()=>'pdf',fileSizeText:()=> '4B',FileTypeIcon:'icon'}, {})
  return {
    render() {index=0;const tree=renderCard({attachment:{file:{...file,attachmentId:'sha256:1'}},onOpenUploadedFile:open,t:key=>key});mounted=true;return tree},
    unmount() {cleanup()}
  }
}
test('preview stays separate, duplicate download clicks are blocked, and unmount aborts the read', async () => {
  const calls = []; let done
  const card = cardHarness((...args) => {calls.push(args);return args[1] ? new Promise(resolve => {done=resolve}) : undefined})
  const tree=card.render(); assert.equal(tree.type,'div')
  const [preview, download]=tree.props.children
  assert.equal(preview.type,'button'); assert.equal(download.type,'button')
  preview.props.onClick();assert.deepEqual(calls[0],['sha256:1'])
  const active=download.props.onClick();await download.props.onClick();assert.equal(calls.length,2)
  assert.equal(card.render().props.children[1].props.disabled,true)
  card.unmount();assert.equal(calls[1][1].signal.aborted,true)
  done();await active
})
test('a failed download exposes retry and the next click can succeed', async () => {
  let attempts=0
  const card=cardHarness(async () => {if (++attempts===1) throw Error('HTTP 404')})
  await card.render().props.children[1].props.onClick()
  let button=card.render().props.children[1]
  assert.equal(button.props.disabled,false);assert.equal(button.props.children,'file.downloadRetry')
  await button.props.onClick();button=card.render().props.children[1]
  assert.equal(attempts,2);assert.equal(button.props.children,'file.download')
})
