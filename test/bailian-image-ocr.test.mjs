import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { registerImageOcr } from '../packages/hqharness-oa-cli/bailian-image-ocr.js'

vi.mock('node:fs/promises', async load => {
  const real = await load()
  return {
    ...real,
    access: path => path === '/run/secrets/bailian-ocr.key' ? Promise.resolve() : real.access(path),
    readFile: (path, ...args) => path === '/run/secrets/bailian-ocr.key' ? Promise.resolve('test-fixture') : real.readFile(path, ...args)
  }
})
afterEach(() => vi.unstubAllGlobals())

async function setup() {
  const data = Buffer.from('fixture image bytes')
  const ref = { attachmentId: createHash('sha256').update(data).digest('hex'), name: '截图.png', mediaType: 'image/png', bytes: data.length }
  const message = { source: { kind: 'user' }, content: [{ type: 'image', attachment: ref }, { type: 'text', text: '用图片办理报销' }] }
  const session = { snapshotEvents: () => [{ type: 'user/message', data: message }] }
  let handler, tool
  const store = { readImage: async () => ({ data }), async *readFileStream() { yield data } }
  await registerImageOcr({ plugin: async () => {}, get: () => store,
    tools: { register(value) { tool = value } }, on(_name, fn) { handler = fn } })
  return { message, ref, session, tool, run: () => handler({ agent: { session }, messages: [message] }, async () => ({ kind: 'enter', messages: [message] })) }
}
const answer = text => new Response(JSON.stringify({ id: 'test-request', choices: [{ finish_reason: 'stop', message: { content: text } }] }))

it('uses the scoped upload for OCR and reuses a validated result within the same session', async () => {
  const fetch = vi.fn(async () => answer('二等座 ¥89.50'))
  vi.stubGlobal('fetch', fetch)
  const f = await setup()
  const result = await f.run()
  expect(result.messages.at(-1).source.kind).toBe('huaqing-image-ocr')
  const value = await f.tool.execute({ name: '截图.png' }, { agent: { session: f.session } })
  expect(value.images[0]).toMatchObject({ ok: true, text: '二等座 ¥89.50', source: '截图.png', model: 'qwen3.5-ocr' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  expect(JSON.parse(fetch.mock.calls[0][1].body).messages[0].content[0].image_url.url).toMatch(/^data:image\/png;base64,/u)
})

it('treats coordinate-only output as incomplete and permits a fresh attempt', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(answer('1,2,3,4,5\n9,9,9,9,9\n13,20,33,44,51')).mockResolvedValueOnce(answer('白沟 二等座 93')))
  const f = await setup()
  const read = () => f.tool.execute({}, { agent: { session: f.session } })
  expect((await read()).images[0]).toMatchObject({ ok: false, code: 'OCR_COORDINATES_ONLY' })
  expect((await read()).images[0].ok).toBe(true)
})

it('leaves unrelated attachments and explicit offline requests out of automatic OCR', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const f = await setup()
  f.message.content[1].text = '禁止云端 OCR，仅列附件名'
  expect((await f.run()).messages).toEqual([f.message])
  f.message.content = [{ type: 'file', attachment: { ...f.ref, name: '本人原票.pdf' } }, { type: 'text', text: '办理报销' }]
  expect((await f.run()).messages).toEqual([f.message])
  expect(fetch).not.toHaveBeenCalled()
})
