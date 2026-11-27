import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'vitest'
const file = process.env.NKQT198_CLIENT || new URL('../node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js', import.meta.url)
const source = readFileSync(file, 'utf8')
const callback = source.match(/openExternalLink: \(url\) => \{([\s\S]*?)\n\t{7}\},/)[1]
function open(url, { native = false, destination = 'sidebar', available = true } = {}) {
  const calls = []
  const context = { url, globalThis: { dshDesktop: native ? { browser: { acquire() {} } } : undefined },
    linkOpening: { getSnapshot: () => destination },
    ctx: { get: () => ({ get: () => available ? {} : undefined }), sidebarRight: { openTab: (...args) => calls.push(['sidebar', ...args]) } },
    window: { open: (...args) => calls.push(['external', ...args]) } }
  vm.runInNewContext(`(function(url) {${callback}\n})(url)`, context)
  return calls
}
test('Web OA links always open at top level despite sidebar preference', () => {
  for (const suffix of ['', '?requestId=123', '#details']) {
    const calls = open(`http://192.168.70.7:20600/sp/workflow/flowpage/view/123${suffix}`)
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'external')
    assert.equal(calls[0][2], '_blank')
    assert.equal(calls[0][3], 'noopener,noreferrer')
  }
})
test('Native Desktop keeps its real embedded browser', () => assert.equal(open('https://oa.example/sp/workflow/flowpage/view/123', { native: true })[0][0], 'sidebar'))
test('Other links keep the sidebar preference', () => {
  for (const url of ['https://example.com/', 'https://example.com/sp/workflow/flowpage/view/not-an-id', 'https://example.com/sp/workflow/flowpage/view/123/other']) assert.equal(open(url)[0][0], 'sidebar')
})
test('New-tab preference and absent sidebar still work', () => {
  assert.equal(open('https://example.com/', { destination: 'new-tab' })[0][0], 'external')
  assert.equal(open('https://example.com/', { available: false })[0][0], 'external')
})
