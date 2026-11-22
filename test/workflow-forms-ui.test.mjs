import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

let definition
const clientWindow = { __ModuleLoader__: { load: value => { definition = value } } }
vm.runInNewContext(readFileSync(new URL('../packages/dsh-desktop-client-ui/client.js', import.meta.url), 'utf8'), {
  URL, window: clientWindow
})
const { createWorkflowFeed } = definition.factory(() => ({}))
const id = '1338789401323945989'
const url = `http://oa.test/sp/workflow/flowpage/view/${id}?requestId=${id}`
const event = (type, seq, data) => ({ type: 'event', event: { type, seq, data, time: Date.now() + 1000 } })
const call = (seq, turn = 1) => event('tool/call', seq, { name: 'huaqing_oa', callId: 'call-1', turn })
const result = (seq, changes = {}, turn = 1) => event('tool/result', seq, { turn, message: { toolCallId: 'call-1', content: [{ type: 'text', text: JSON.stringify({
  workflowLink: { requestId: id, profile: 'oa-test', url, source: 'oa-profile-weaver-e10' },
  envelope: { ok: true, operation: 'oa.expense.draft.fill', data: { targetRequestId: id, readback: 'live', dryRun: false } }, ...changes
}) }] } })
const end = (seq, turn = 1) => event('turn/end', seq, { turn, reason: { kind: 'completed' } })
const lookup = (seq, requestId, turn = 1) => result(seq, {
  workflowLink: { requestId, profile: 'oa-test', url: url.replaceAll(id, requestId), source: 'oa-profile-weaver-e10' },
  envelope: { ok: true, operation: 'oa.workflow.detail', data: { requestId } }
}, turn)
function feed(initial = []) {
  let listener
  let snapshot = { entries: initial, change: { kind: 'replace', entries: initial } }
  const source = { getSnapshot: () => snapshot, subscribe: fn => { listener = fn; return () => { listener = null } } }
  const publish = vi.fn(), open = vi.fn()
  const dispose = createWorkflowFeed(source, publish, open)
  return { publish, open, dispose, push(entries, kind = 'append') {
    snapshot = { entries: [...snapshot.entries, ...entries], change: { kind, entries } }
    listener?.()
  } }
}
it.each(['oa.expense.draft.fill', 'oa.expense.home.draft', 'oa.workflow.draft.create', 'oa.workflow.form.fill'])('automatically shows a saved %s form only after the live turn finishes', operation => {
  const f = feed()
  f.push([call(1), result(2, { envelope: { ok: true, operation, data: { targetRequestId: id, readback: 'live', dryRun: false } } })])
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
  f.push([end(3)])
  expect(f.publish).toHaveBeenCalledTimes(1)
  expect(f.publish.mock.lastCall[0][0]).toMatchObject({ requestId: id, saved: true, url })
  expect(f.open).toHaveBeenCalledExactlyOnceWith(url)
  f.push([end(3)])
  expect(f.open).toHaveBeenCalledTimes(1)
})
it('holds the base draft and the subsequent fill until the owning turn ends', () => {
  const f = feed([call(1), result(2, { envelope: { ok: true, operation: 'oa.expense.draft', data: { requestId: id, draftSaved: true, readback: 'live' } } })])
  expect(f.publish).not.toHaveBeenCalled()
  f.push([call(3), result(4)])
  f.push([call(5), result(6, { envelope: { ok: true, operation: 'oa.workflow.detail', data: { requestId: id, requestName: 'Reimbursement' } } })])
  f.push([event('turn/end', 7, { turn: 2, reason: { kind: 'completed' } })])
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
  f.push([end(8)])
  expect(f.publish).toHaveBeenCalledTimes(1)
  expect(f.publish.mock.lastCall[0]).toEqual([expect.objectContaining({ requestId: id, saved: true, url })])
  expect(f.open).toHaveBeenCalledExactlyOnceWith(url)
})
it('shows historical cards without opening them on mount, prepend or reconnect', () => {
  const f = feed([call(1), result(2), end(3)])
  expect(f.publish).toHaveBeenCalledTimes(1)
  f.push([call(4), result(5), end(6)], 'replace')
  f.push([end(7)], 'prepend')
  expect(f.open).not.toHaveBeenCalled()
})
it.each([
  { issue: { code: 'TIMEOUT' } },
  { envelope: { ok: false } },
  { envelope: { ok: true, data: { targetRequestId: id, dryRun: true } } },
  { workflowLink: { requestId: id, url: 'javascript:alert(1)' } }
])('rejects failed, uncertain, dry-run and unsafe results %j', changes => {
  const f = feed(); f.push([call(1), result(2, changes), end(3)])
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
})
it('querying an existing form shows its card without triggering automatic navigation', () => {
  const f = feed()
  f.push([call(1), result(2, { envelope: { ok: true, operation: 'oa.workflow.detail', data: { requestId: id } } })])
  expect(f.publish).not.toHaveBeenCalled()
  f.push([end(3)])
  expect(f.publish.mock.lastCall[0][0].saved).toBe(false)
  expect(f.open).not.toHaveBeenCalled()
})
it('publishes only the saved form when the same turn consults multiple historical forms', () => {
  const other = ['1338789401323945990', '1338789401323945991', '1338789401323945992']
  const f = feed()
  f.push([
    call(1), lookup(2, other[0]),
    call(3), result(4),
    call(5), lookup(6, other[1]),
    call(7), lookup(8, other[2]),
    end(9)
  ])
  expect(f.publish.mock.lastCall[0]).toEqual([expect.objectContaining({ requestId: id, saved: true })])
  expect(f.open).toHaveBeenCalledExactlyOnceWith(url)
})
it('clears earlier results and does not turn a multi-form lookup into a new card list', () => {
  const f = feed([call(1), result(2), end(3)])
  f.push([event('turn/start', 4, { turn: 2 })])
  expect(f.publish.mock.lastCall[0]).toEqual([])
  f.push([call(5, 2), lookup(6, id, 2), call(7, 2), lookup(8, '1338789401323945990', 2), end(9, 2)])
  expect(f.publish).toHaveBeenCalledTimes(2)
  expect(f.open).not.toHaveBeenCalled()
})
it('replaying a conversation hydrates only the latest turn, including a saved partial draft', () => {
  const other = '1338789401323945990'
  const f = feed([
    call(1), lookup(2, other), end(3),
    call(4, 2), result(5, { envelope: { ok: true, operation: 'oa.expense.draft', data: { requestId: id, draftSaved: true, readback: 'live' } } }, 2),
    call(6, 2), lookup(7, other, 2), end(8, 2)
  ])
  expect(f.publish).toHaveBeenCalledTimes(1)
  expect(f.publish.mock.lastCall[0]).toEqual([expect.objectContaining({ requestId: id, saved: true })])
  expect(f.open).not.toHaveBeenCalled()
})
it('never treats a preview or unverified write as a completed fill', () => {
  const f = feed()
  f.push([call(1), result(2, { envelope: { ok: true, operation: 'oa.expense.draft.fill', data: { targetRequestId: id, readback: 'not-run' } } }), end(3)])
  expect(f.open).not.toHaveBeenCalled()
})
it('ignores another tool and unsubscribes on session teardown', () => {
  const f = feed()
  f.push([result(1), end(2)])
  expect(f.publish).not.toHaveBeenCalled()
  f.dispose()
  f.push([call(3), result(4), end(5)])
  expect(f.open).not.toHaveBeenCalled()
})

it('does not auto-open historical pages streamed as append during initial hydration', () => {
  const f = feed()
  const entries = [call(1), result(2), end(3)]
  for (const entry of entries) entry.event.time = 1
  f.push(entries)
  expect(f.publish).toHaveBeenCalledTimes(1)
  expect(f.open).not.toHaveBeenCalled()
})

it('keeps the manual entry but does not interrupt a cancelled or failed turn', () => {
  const f = feed()
  f.push([call(1), result(2)])
  expect(f.publish).not.toHaveBeenCalled()
  f.push([event('turn/end', 3, { turn: 1, reason: { kind: 'cancelled' } })])
  expect(f.publish).toHaveBeenCalledTimes(1)
  expect(f.open).not.toHaveBeenCalled()
})

it.each(['web', 'desktop'])('opens OA form links in the correct %s browser context', surface => {
  if (surface === 'desktop') clientWindow.dshDesktop = { protocolVersion: 1, browser: { acquire() {} } }
  const openTab = vi.fn()
  const desktop = surface === 'desktop'
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: vi.fn()
      .mockReturnValueOnce([[{ requestId: id, profile: 'oa-test', url, saved: true }], vi.fn()])
      .mockReturnValueOnce([new Set(), vi.fn()])
      .mockReturnValueOnce(['', vi.fn()]),
    useCallback: callback => callback,
    useEffect: () => {}
  }
  const { apply } = definition.factory(name => name === 'react' ? React : {})
  let card
  const slots = {
    inject: (name, register) => { if (name === 'conversation.input.dock') register() },
    register: (config, component) => { card = component({ ...config.inject('session'), t: key => key }) }
  }
  try {
    apply({ slots, effect() {}, inject: (_keys, setup) => setup({
      slots, locale: { register() {} }, sessions: { binding() {} },
      sidebarRightTabs: { get: () => true }, sidebarRight: { openTab }
    }) })
    const anchor = card.children[1].children[1]
    expect(anchor.type).toBe('a')
    expect(anchor.props.href).toBe(url)
    if (desktop) {
      const preventDefault = vi.fn()
      anchor.props.onClick({ button: 0, preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
      expect(openTab).toHaveBeenCalledWith('browser', { params: { url } })
    } else {
      expect(anchor.props).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' })
      expect(anchor.props.onClick).toBeUndefined()
      expect(openTab).not.toHaveBeenCalled()
    }
  } finally {
    delete clientWindow.dshDesktop
  }
})
