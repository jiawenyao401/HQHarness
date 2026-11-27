import { strToU8, zipSync } from 'fflate'
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createAutomationRoutingPolicy } from '../packages/hqharness-automation/tool-routing.js'
import { apply } from '../packages/hqharness-oa-cli/index.js'

const roots = []
const disposers = []
afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(outcome = 'allowed-once', mode = 'workspace-write') {
  const temp = await mkdtemp(join(tmpdir(), 'hqharness-oa-cli-boundaries-'))
  roots.push(temp)
  const dirs = ['docs/generated', 'examples', 'dist', 'oa-skills/oa-workflow-travel-expense-reimbursement', 'workspace', 'outside']
  await Promise.all(dirs.map(path => mkdir(join(temp, path), { recursive: true })))
  await Promise.all([
    cp(resolve('.build/huaqing-cli/docs/generated/command-catalog.json'), join(temp, 'docs/generated/command-catalog.json')),
    writeFile(join(temp, 'dist/cli.js'), ''),
    writeFile(join(temp, 'oa-skills/oa-workflow-travel-expense-reimbursement/SKILL.md'), ''),
    writeFile(join(temp, 'examples/node-process.mjs'), `
      let auth = 'active'
      let reads = 0
      let uploads = 0
      let saves = 0
      export function runOperation({ operation, input, profile, execution, env }) {
        if (input.targetRequestId === '777') {
          if (operation === 'oa.expense.inspect') return { envelope: { ok: true, data: { targetRequestId: '777',
            revision: 'a'.repeat(64), fillStatus: { recordedTotalAmount: null } } } }
          if (!execution?.dryRun) throw Error('An unverified split must not write or upload')
          return { envelope: { ok: true, data: { dryRun: true, draftSaved: false } } }
        }
        if (operation === 'oa.city.search') return { envelope: { ok: true, data: { items: input.query === '保定市' ? [{cityName: '保定市'}] : [] } } }
        if (operation === 'auth.logout') { auth = 'logged-out'; return { envelope: { ok: true } } }
        if (operation === 'auth.status') return { envelope: { ok: true, data: { status: auth } } }
        if (operation === 'auth.login') { auth = 'active'; return { envelope: { ok: true, data: { status: auth } } } }
        if (operation === 'oa.expense.invoice.locate' && input.numbers.includes('12345678901234567890')) {
          return { envelope: { ok: true, data: { status: 'confirmed', targetRequestId: '986', linkedNumbers: input.numbers, pendingNumbers: [] } } }
        }
        if (operation === 'oa.expense.invoice.locate') return { envelope: { ok: true, data: { status: 'no-claim' } } }
        if ((operation === 'oa.invoice.upload' || operation === 'oa.expense.invoice.save' && input.targetRequestId === '986') && /invoice-original/su.test(execution?.idempotencyKey ?? '')) {
          uploads++
          return { envelope: { ok: false, error: { code: 'OA_ATTACHMENT_FORMAT_INVALID' } } }
        }
        if (operation === 'oa.expense.draft.fill' && input.targetRequestId === '986') {
          return { envelope: { ok: true, data: execution.dryRun ? {} : { draftFieldsSaved: true, readback: 'live', targetRequestId: '986', uploads, saves: ++saves } } }
        }
        if (input.targetRequestId === '985') {
          if (operation === 'oa.expense.inspect') return { envelope: { ok: true, data: { targetRequestId: '985', canEdit: true, referencedInvoiceIds: [] } } }
          if (operation === 'oa.expense.draft.fill') return { envelope: { ok: true, operation,
            data: execution.dryRun ? {} : { draftFieldsSaved: true, readback: 'live', targetRequestId: '985', revision: 'b'.repeat(64), uploads } } }
          if (operation === 'oa.expense.invoice.save' && input.expenseType === 'home-travel' && input.material.expectedNumber && input.material.path.endsWith('original.ofd')) {
            return { envelope: { ok: true, data: { invoiceSaved: true, infoId: '321', readback: 'live' } } }
          }
          if (operation === 'oa.expense.invoice.save' && input.material?.source === 'oa-ocr' && (input.material.expected?.number || input.material.expectedNumber || input.material.path.endsWith('发票.pdf'))) {
            uploads++
            return { envelope: { ok: true, data: { invoiceSaved: true, infoId: '321', readback: 'live' } } }
          }
          if (operation === 'oa.expense.invoice.verify' && input.invoice?.infoId === '321') {
            return { envelope: { ok: true, data: { verificationObserved: true } } }
          }
          if (operation === 'oa.expense.invoice.link' && input.existingRowsOnly === true && input.invoices[0]?.infoId === '321' &&
              input.expectedRevision === 'b'.repeat(64)) {
            return { envelope: { ok: true, data: { linkedToDraft: true, preservedFieldsMatched: true, targetRequestId: '985', readback: 'live', invoiceCount: 1 } } }
          }
        }
        if (operation === 'oa.expense.invoice.save' && input.targetRequestId === '987') return { envelope: { ok: false, error: { code: 'OA_EXPENSE_RESOURCE_CONFLICT' } } }
        if (operation === 'oa.expense.inspect' && input.targetRequestId === '987') {
          if (++reads > 1) throw Error('Duplicate conflict check')
          return { envelope: { ok: true, data: { referencedInvoiceIds: [] } } }
        }
        if (operation === 'oa.expense.draft.fill' && input.targetRequestId === '987') return { envelope: { ok: true, data: { draftFieldsSaved: true, readback: 'live', targetRequestId: '987' } } }
        if (operation === 'profile.show') return { envelope: { ok: true, data: { name: profile, connections: { oa: { config: { provider: 'oa', baseUrl: 'http://test.invalid/papi/openapi' } } } } } }
        if (operation === 'oa.workflow.search' && input.keyword === '报销') {
          const names = ['差旅费报销', '往返居住地费用报销', '科研项目差旅费报销', '差旅费汇总报销', '采购申请', '出差申请', '业务接待费报销']
          return { envelope: { ok: true, data: { items: names.map(workflowName => ({ workflowName })), matchCount: names.length, truncated: false } } }
        }
        if (operation === 'operations.status') {
          return { issue: null, envelope: { ok: true, data: { operation: 'oa.workflow.submit', lookedUpKey: input.idempotencyKey } } }
        }
        return { operation, input, profile, execution, selectedWorkflowId: env?.HQHARNESS_OA_WORKFLOW_ID ?? null }
      }
    `)
  ])
  const workspace = join(temp, 'workspace')
  const request = vi.fn(async () => outcome)
  const events = []
  const attachments = new Map()
  const definitions = new Map()
  const get = (name = 'huaqing_oa') => definitions.get(name)
  let guard
  const tools = { get, register: tool => { definitions.set(tool.name, tool) }, guard: fn => { guard = fn } }
  await apply({
    get: name => {
      if (name === 'approval') return { request }
      if (name === 'attachments') return { fileHostPath: ref => attachments.get(ref.attachmentId) }
    },
    plugin: vi.fn(),
    sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: workspace }) },
    effect: effect => disposers.push(effect()),
    systemPrompt: { section() {} },
    logger: { error: error => { throw new Error(error) } },
    tools
  }, { resources: temp })
  const agent = { session: { header: { id: 'synthetic-session', cwd: workspace }, snapshotEvents: () => events } }
  const exec = { agent, name: 'huaqing_oa', callId: 'call1' }
  return { agent, exec, tools, shellBlocked: () => guard({ name: 'bash', agent }), workspace, outside: join(temp, 'outside'), request, events, attachments,
    call: (operation, input, execution, keyScope) => get().execute({ operation, profile: 'oa-test', input, ...(execution ? { execution } : {}), ...(keyScope ? { keyScope } : {}) }, exec) }
}

it('keeps write approval tied to the actual execution and does not grant it through the JSON confirm option', async () => {
  const { call, request, agent } = await fixture('rejected')
  await expect(call('oa.workflow.submit', { targetRequestId: '123' })).rejects.toMatchObject({ code: 'HUAQING_OA_CONFIRMATION_REQUIRED' })
  expect(request).not.toHaveBeenCalled()
  await expect(call('operations.apply', { executionId: 'original', targetRequestId: '123' }, { confirm: true }))
    .rejects.toMatchObject({ code: 'HUAQING_OA_APPROVAL_REQUIRED' })
  expect(request).toHaveBeenCalledOnce()
  const ask = request.mock.calls[0][0]
  expect(ask.agent).toBe(agent)
  expect(ask.toolName).toBe('huaqing_oa')
  expect(ask.displayReason.zh).toContain('oa.workflow.submit')
  expect(ask.displayReason.zh).toContain('123')
})

it('forwards only an explicit call-scoped workflow choice and rejects conflicting selectors', async () => {
  const { tools, exec, call } = await fixture()
  const tool = tools.get('huaqing_oa')
  const schema = await call('schema', { operation: 'oa.expense.home.draft' })
  expect(schema.inputSchema.properties.workflowId.type).toBe('string')
  const old = process.env.HQHARNESS_OA_WORKFLOW_ID
  process.env.HQHARNESS_OA_WORKFLOW_ID = '999'
  try {
    expect(await call('oa.workflow.search', { keyword: '居住地' })).toMatchObject({ selectedWorkflowId: null })
    const selected = await tool.execute({ operation: 'oa.expense.home.draft', profile: 'oa-test', workflowId: '17',
      input: {}, execution: { dryRun: true } }, exec)
    expect(selected).toMatchObject({ selectedWorkflowId: '17', input: { workflowId: '17' } })
    await expect(tool.execute({ operation: 'oa.expense.home.draft', profile: 'oa-test', workflowId: '17',
      input: { workflowId: '18' }, execution: { dryRun: true } }, exec)).rejects.toMatchObject({ code: 'HUAQING_OA_INVALID_INPUT' })
  } finally {
    if (old === undefined) delete process.env.HQHARNESS_OA_WORKFLOW_ID
    else process.env.HQHARNESS_OA_WORKFLOW_ID = old
  }
})

it('reads desktop-owned travel references without falling through to CLI or escaping the skill root', async () => {
  const { call, request } = await fixture()
  const entry = await call('skill.reference', { name: 'oa-travel-reimbursement', file: 'SKILL.md' })
  expect(entry).toMatchObject({ name: 'oa-travel-reimbursement', file: 'SKILL.md' })
  expect(entry.content.length).toBeGreaterThan(0)
  const reference = await call('skill.reference', { name: entry.name, file: 'references/partial-save.md' })
  expect(reference.content.length).toBeGreaterThan(0)
  expect(await call('schema', { operation: 'travel.check' })).toMatchObject({ id: 'travel.check' })
  expect(await call('travel.check', {})).toMatchObject({ valid: false })
  await expect(call('skill.reference', { name: entry.name, file: '../index.js' })).rejects.toMatchObject({ code: 'HUAQING_OA_INVALID_INPUT' })
  await expect(call('skill.reference', { name: entry.name, file: 'references/missing.md' })).rejects.toMatchObject({ code: 'HUAQING_OA_REFERENCE_UNAVAILABLE' })
  expect(request).not.toHaveBeenCalled()
})

it('requires desktop write approval for the new complete draft fields operation', async () => {
  const { call, request } = await fixture('rejected')
  expect(await call('schema', { operation: 'oa.expense.draft.fill' })).toMatchObject({ effects: ['remote-write'] })
  await expect(call('oa.expense.draft.fill', { targetRequestId: '123' })).rejects.toMatchObject({ code: 'HUAQING_OA_CONFIRMATION_REQUIRED' })
  expect(request).not.toHaveBeenCalled()
  await expect(call('oa.expense.draft.fill', { targetRequestId: '123' }, { confirm: true, idempotencyKey: 'synthetic-fill' })).rejects.toMatchObject({ code: 'HUAQING_OA_APPROVAL_REQUIRED' })
  expect(request).toHaveBeenCalledOnce()
})

it('isolates model write keys by session and operation while preserving explicit legacy recovery', async () => {
  const { call, agent, request } = await fixture()
  await expect(call('oa.expense.draft.fill', {}, { confirm: true })).rejects.toMatchObject({ code: 'HUAQING_OA_IDEMPOTENCY_REQUIRED' })
  expect(request).not.toHaveBeenCalled()
  const flags = { confirm: true, idempotencyKey: 'common-model-key' }
  const first = await call('oa.expense.draft.fill', {}, flags)
  const repeated = await call('oa.expense.draft.fill', {}, flags)
  expect(first.execution.idempotencyKey).toMatch(/^desktop-session-[a-f0-9]{64}$/u)
  expect(repeated.execution.idempotencyKey).toBe(first.execution.idempotencyKey)
  agent.session.header.id = 'another-session'
  const other = await call('oa.expense.draft.fill', {}, flags)
  expect(other.execution.idempotencyKey).not.toBe(first.execution.idempotencyKey)
  const lookup = await call('operations.status', { operation: 'oa.expense.draft.fill', idempotencyKey: flags.idempotencyKey })
  expect(lookup.envelope.data.lookedUpKey).toBe(other.execution.idempotencyKey)
  const legacy = await call('operations.status', { operation: 'oa.expense.draft.fill', idempotencyKey: flags.idempotencyKey }, undefined, 'original')
  expect(legacy.envelope.data.lookedUpKey).toBe(flags.idempotencyKey)
  await expect(call('oa.expense.draft.fill', {}, flags, 'original')).rejects.toMatchObject({ code: 'HUAQING_OA_INVALID_INPUT' })
})

it('limits material paths to the current workspace before executing or requesting approval', async () => {
  const { call, outside, workspace, request } = await fixture()
  const allowed = join(workspace, 'approved.pdf')
  await writeFile(allowed, '%PDF-1.7')
  const outsidePath = join(outside, 'outside.pdf')
  await writeFile(outsidePath, '%PDF-1.7')
  await symlink(outside, join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  await expect(call('operations.prepare', { operation: 'oa.expense.draft', materials: [{ path: join(workspace, 'escape', 'outside.pdf') }] }))
    .rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
  await expect(call('operations.apply', { executionId: 'original', input: { materials: [{ path: outsidePath }] } }, { confirm: true }))
    .rejects.toMatchObject({ code: 'HUAQING_OA_INVALID_INPUT' })
  await expect(call('oa.invoice.recognize', { path: allowed }, { confirm: true, idempotencyKey: 'synthetic-recognize' }))
    .resolves.toMatchObject({ operation: 'oa.invoice.recognize', input: { path: await realpath(allowed) } })
  expect(request).toHaveBeenCalledOnce()
})

it('rejects provider changes, download writes in read-only mode, and unreviewed commands', async () => {
  const { call, workspace, request } = await fixture('allowed-once', 'read-only')
  await expect(call('auth.status', { provider: 'agentos' })).rejects.toMatchObject({ code: 'HUAQING_OA_INVALID_INPUT' })
  await expect(call('oa.file.download', { targetPath: join(workspace, 'new.pdf') })).rejects.toMatchObject({ code: 'HUAQING_OA_WORKSPACE_READ_ONLY' })
  await expect(call('api.raw', {})).rejects.toMatchObject({ code: 'HUAQING_OA_OPERATION_UNAVAILABLE' })
  expect(request).not.toHaveBeenCalled()
})

it('admits only exact uploaded material paths from this conversation’s human messages', async () => {
  const { call, outside, events, attachments } = await fixture()
  const uploaded = join(outside, 'original.pdf')
  const unreferenced = join(outside, 'other.pdf')
  await Promise.all([writeFile(uploaded, '%PDF-1.7'), writeFile(unreferenced, '%PDF-1.7')])
  const attachmentId = 'user-file'
  attachments.set(attachmentId, uploaded)
  attachments.set('other-session-file', unreferenced)
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file', attachment: { attachmentId } }] } })
  await expect(call('oa.file.inspect', { paths: [uploaded] })).resolves.toMatchObject({ input: { paths: [uploaded] } })
  await expect(call('oa.file.inspect', { paths: [unreferenced] })).rejects.toMatchObject({ code: 'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE' })
})

it('admits one strict PTC wrapper only when the built-in OA definition is registered', async () => {
  const { tools, agent, exec } = await fixture()
  const policy = createAutomationRoutingPolicy(undefined, undefined, tools)
  const ptc = { ...exec, name: 'run_code', arguments: { code: 'return await tools.huaqing_oa({"operation":"system.info","input":{}});' } }
  expect(policy.guard(ptc)).toBeUndefined()
  expect(policy.guard({ ...ptc, arguments: { code: ptc.arguments.code + ' await import("node:fs");' } })).toContain('HQ_ROUTING_DIRECT_REQUIRED')
  expect(createAutomationRoutingPolicy(undefined, undefined, { get: () => ({ name: 'huaqing_oa' }) }).guard(ptc)).toContain('HQ_ROUTING_UNTRUSTED')
  policy.claim({ agent, turn: 1, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '工具模式：全程界面' }] } })
  expect(policy.guard(ptc)).toContain('HQ_ROUTING_PREFERRED')
})

it('publishes workflow tools and leaves business selection to the Skill', async () => {
  const { call } = await fixture()
  const { operations } = await call('commands.list', {})
  expect(operations.map(operation => operation.id)).toEqual(expect.arrayContaining([
    'oa.expense.draft', 'oa.expense.home.draft', 'oa.workflow.travel.application.draft', 'oa.workflow.plan'
  ]))
  const search = await call('oa.workflow.search', { keyword: '报销' })
  expect(search.envelope.data.items.map(row => row.workflowName)).toEqual([
    '差旅费报销', '往返居住地费用报销', '科研项目差旅费报销', '差旅费汇总报销', '采购申请', '出差申请', '业务接待费报销'
  ])
})

it('shares one travel draft key across different model keys and prepare paths in the same turn', async () => {
  const { call, events } = await fixture()
  events.push({ type: 'turn/start', data: { turn: 1 } })
  const first = await call('oa.expense.draft', { reason: 'first trip' }, { confirm: true, idempotencyKey: 'first' })
  const second = await call('oa.expense.draft', { reason: 'second trip' }, { confirm: true, idempotencyKey: 'second' })
  const prepared = await call('operations.prepare', { operation: 'oa.expense.draft' }, { idempotencyKey: 'prepare' })
  expect(second.execution.idempotencyKey).toBe(first.execution.idempotencyKey)
  expect(prepared.execution.idempotencyKey).toBe(first.execution.idempotencyKey)
  const lookup = await call('operations.status', { operation: 'oa.expense.draft', idempotencyKey: 'first' })
  expect(lookup.envelope.data.lookedUpKey).toBe(first.execution.idempotencyKey)
  events.push({ type: 'turn/start', data: { turn: 2 } })
  const later = await call('oa.expense.draft', {}, { confirm: true, idempotencyKey: 'first' })
  expect(later.execution.idempotencyKey).not.toBe(first.execution.idempotencyKey)
})

it('stops invoice retries at the real tool boundary and returns the confirmed draft link and pending tickets', async () => {
  const { call, request, events, shellBlocked } = await fixture()
  events.push({ type: 'user/message', data: { id: 'travel-turn', source: { kind: 'user' },
    content: [{ type: 'text', text: '帮我报销这趟出差' }] } })
  const targetRequestId = '987', write = { confirm: true, idempotencyKey: 'case' }
  const first = await call('oa.expense.invoice.save', { targetRequestId }, write)
  expect(first).toMatchObject({ conflictCheck: { operation: 'oa.expense.inspect', linkedCount: 0 }, finalResponseRequired: false })
  expect(shellBlocked()).toContain('HUAQING_OA_TRAVEL_FINISH')
  expect(await call('oa.expense.inspect', { targetRequestId })).toMatchObject({ envelope: { ok: true, data: { referencedInvoiceIds: [] } } })
  expect(await call('oa.expense.invoice.verify', { targetRequestId }, write)).toMatchObject({ error: { code: 'HUAQING_OA_INVOICE_CONFLICT_STOP' } })
  expect(await call('operations.status', { executionId: 'original' })).toMatchObject({ error: { code: 'HUAQING_OA_INVOICE_CONFLICT_STOP' } })
  const payload = { targetRequestId, rowMode: 'perInvoice', invoices: [{ number: '26139520372000031248', date: '2026-09-19', totalAmount: '54.00' }] }
  const saved = await call('oa.expense.draft.fill', payload, write)
  expect(saved).toMatchObject({ finalResponseRequired: true, workflowLink: { url: 'http://test.invalid/sp/workflow/flowpage/view/987?requestId=987' },
    pendingInvoices: [{ number: payload.invoices[0].number, amount: '54.00' }] })
  expect(await call('operations.prepare', { operation: 'oa.expense.invoice.link', targetRequestId }, write))
    .toMatchObject({ error: { code: 'HUAQING_OA_INVOICE_CONFLICT_STOP' } })
  expect(request).toHaveBeenCalledTimes(2)
})

it('attempts invoice upload before the real tool dispatches draft fill, tries the next original after format rejection, and returns the draft', async () => {
  const { tools, exec, workspace, events, request } = await fixture()
  events.push({ type: 'user/message', data: { id: 'travel-upload-turn', source: { kind: 'user' },
    content: [{ type: 'text', text: '帮我报销这趟出差' }] } })
  const invoices = ['26139520372000031248', '26139520372000031249'].map(number => ({ number, date: '2026-09-19', totalAmount: '54.00' }))
  const invoiceOriginals = invoices.map((ticket, i) => ({ number: ticket.number, path: join(workspace, `original-${i}.ofd`), sha256: String(i + 1).repeat(64) }))
  await Promise.all(invoiceOriginals.map(file => writeFile(file.path, 'synthetic OFD')))
  const tool = tools.get()
  const args = { operation: 'oa.expense.draft.fill', profile: 'oa-test', invoiceOriginals,
    input: { targetRequestId: '986', rowMode: 'perInvoice', invoices }, execution: { confirm: true, idempotencyKey: 'upload-once' } }
  const saved = await tool.execute(args, exec)
  expect(saved).toMatchObject({ finalResponseRequired: true, invoiceUploads: { status: 'stopped', notAttempted: [],
    attempted: invoices.map(({ number }) => ({ number, status: 'upload-not-confirmed', reason: 'OA_ATTACHMENT_FORMAT_INVALID' })) },
    envelope: { data: { uploads: 2, saves: 1 } }, pendingInvoices: invoices.map(ticket => ({ number: ticket.number })) })
  expect(request.mock.calls.map(([value]) => value.reason.split(' ')[2])).toEqual(['oa.expense.draft.fill', 'oa.invoice.upload', 'oa.invoice.upload'])
  expect(await tool.execute({ operation: 'oa.invoice.upload', profile: 'oa-test', input: {}, execution: args.execution }, exec))
    .toMatchObject({ error: { code: 'HUAQING_OA_INVOICE_APPEND_BLOCKED', retryable: false } })
  expect((await tool.execute(args, exec)).envelope.data.uploads).toBe(2)
})

const testInvoiceNumber = '26139520372000031248'
const invoiceOfd = text => zipSync({
  'OFD.xml': strToU8('<OFD><DocBody><DocRoot>Doc.xml</DocRoot></DocBody></OFD>'),
  'Doc.xml': strToU8('<Document><Pages><Page ID="1" BaseLoc="Page.xml"/></Pages></Document>'),
  'Page.xml': strToU8(`<Page><Content><Layer><TextObject><TextCode>${text}</TextCode></TextObject></Layer></Content></Page>`)
})

it('returns the original linked form for a parsed repeat before any draft or upload is dispatched', async () => {
  const { exec, workspace, tools, events, call } = await fixture()
  events.push({ type: 'user/message', data: { id: 'repeat-tickets', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我报销这趟出差' }] } })
  const path = join(workspace, 'repeat.ofd')
  await writeFile(path, invoiceOfd('发票号码 12345678901234567890'))
  await tools.get('huaqing_offline_file').execute({ action: 'read', path }, exec)
  const result = await call('oa.expense.draft', {}, { confirm: true, idempotencyKey: 'another-conversation' })
  expect(result).toMatchObject({ finalResponseRequired: true, existingInvoiceForm: true, workflowLink: { requestId: '986' },
    envelope: { data: { status: 'confirmed', linkedNumbers: ['12345678901234567890'] } } })
})

it.each(['omitted', 'nested'])('uses this turn’s parsed OFD original even with %s invoiceOriginals', async mode => {
  const { tools, exec, workspace, events } = await fixture()
  events.push({ type: 'user/message', data: { id: 'auto-upload-doc', source: { kind: 'user' },
    content: [{ type: 'text', text: '帮我报销这趟出差' }] } })
  const path = join(workspace, 'ticket.ofd')
  await writeFile(path, invoiceOfd('发票号码 ' + testInvoiceNumber))
  const parsed = await tools.get('huaqing_offline_file').execute({ action: 'read', path }, exec)
  expect(parsed).toMatchObject({ ok: true, recognition: 'oa-ocr' })
  expect(parsed).not.toHaveProperty('text')
  const invoices = [{ number: testInvoiceNumber, date: '2026-09-19', totalAmount: '54.00' }]
  const wrongModelHint = { number: testInvoiceNumber, path: join(workspace, 'does-not-exist.pdf'), sha256: 'a'.repeat(64) }
  const result = await tools.get().execute({ operation: 'oa.expense.draft.fill', profile: 'oa-test',
    input: { targetRequestId: '986', rowMode: 'perSegment', invoices,
      ...(mode === 'nested' ? { invoiceOriginals: [wrongModelHint] } : {}) },
    execution: { confirm: true, idempotencyKey: 'auto-upload' } }, exec)
  expect(result).toMatchObject({ invoiceUploads: { attempted: [{ number: testInvoiceNumber, reason: 'OA_ATTACHMENT_FORMAT_INVALID' }] },
    envelope: { data: { uploads: 1, saves: 1 } } })
})

it.each(['ambiguous', 'prior-turn'])('keeps ambiguous files separate from claims and excludes prior-turn files: %s', async mode => {
  const { tools, exec, workspace, events } = await fixture()
  const human = id => ({ type: 'user/message', data: { id, source: { kind: 'user' },
    content: [{ type: 'text', text: '帮我报销这趟出差' }] } })
  events.push(human('source-document'))
  const paths = [join(workspace, 'one.ofd'), join(workspace, 'two.ofd')]
  if (mode === 'ambiguous') {
    for (const [i, path] of paths.entries()) await writeFile(path, invoiceOfd('发票号码 ' + testInvoiceNumber + ' 样本 ' + i))
  } else {
    await writeFile(paths[0], invoiceOfd('发票号码 ' + testInvoiceNumber))
    paths.pop()
  }
  await tools.get('huaqing_offline_file').execute({ action: 'read_documents', paths }, exec)
  if (mode === 'prior-turn') events.push(human('different-human-turn'))
  const result = await tools.get().execute({ operation: 'oa.expense.draft.fill', profile: 'oa-test',
    input: { targetRequestId: '986', rowMode: 'perSegment', invoices: [{number: testInvoiceNumber}] },
    execution: { confirm: true, idempotencyKey: 'do-not-upload' } }, exec)
  expect(result.invoiceUploads.notAttempted).toEqual([testInvoiceNumber])
  expect(result.invoiceUploads.attempted).toHaveLength(mode === 'ambiguous' ? 2 : 0)
  expect(result.envelope.data.uploads).toBe(mode === 'ambiguous' ? 2 : 0)
  if (mode === 'ambiguous') expect(result.invoiceUploads.ambiguousOriginals).toEqual([testInvoiceNumber])
})

it('hosts the genuine invoice admission and exact in-place linking; success requires saved and independently read association', async () => {
  const { tools, exec, workspace, events, request } = await fixture()
  events.push({ type: 'user/message', data: { id: 'official-admit-and-link', source: { kind: 'user' },
    content: [{ type: 'text', text: '帮我报销这趟出差' }] } })
  const path = join(workspace, 'original.ofd')
  await writeFile(path, invoiceOfd('发票号码 ' + testInvoiceNumber))
  await tools.get('huaqing_offline_file').execute({ action: 'read', path }, exec)
  const result = await tools.get().execute({ operation: 'oa.expense.draft.fill', profile: 'oa-test',
    input: { targetRequestId: '985', rowMode: 'perSegment', invoices: [{ number: testInvoiceNumber,
      buyer: 'Synthetic Buyer', date: '2026-09-19', totalAmount: '54.00', claimedAmount: '54.00', description: '测试' }] },
    execution: { confirm: true, idempotencyKey: 'fill-and-link-native' } }, exec)
  expect(result).toMatchObject({ invoiceUploads: { attempted: [{ number: testInvoiceNumber, status: 'entity-confirmed' }] },
    invoiceAssociation: { linkedNumbers: [testInvoiceNumber], readback: 'live' },
    envelope: { data: { uploads: 1 } }, pendingInvoices: [] })
  expect(request.mock.calls.map(([value]) => value.reason.split(' ')[2])).toEqual(
    ['oa.expense.draft.fill', 'oa.expense.invoice.save', 'oa.expense.invoice.verify', 'oa.expense.invoice.link'])
})


it('restores a logged-out OA application session before an authorized delegated trip lookup', async () => {
  const { call, events, request } = await fixture()
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, id: 'delegated',
    content: [{ type: 'text', text: '这是我领导上次出差的发票。现在我帮她走报销流程。' }] } })
  await call('auth.logout', {})
  const before = request.mock.calls.length
  await call('oa.person.resolve', { name: '测试' })
  await call('oa.person.resolve', { name: '测试' })
  expect(request.mock.calls.slice(before).map(([r]) => r.reason)).toEqual(['Huaqing OA: auth.login (profile oa-test)'])
  expect((await call('oa.invoice.recognize', {})).error.code).toBe('HUAQING_OA_USE_TRAVEL_UPLOAD_ONCE')
})

it('uploads the home original once even when a summary lists the same number and the agent selects the ordinary form tool', async () => {
  const { tools, exec, workspace, events, request } = await fixture()
  events.push({ type: 'user/message', data: { id: 'home-upload', source: { kind: 'user' },
    content: [{ type: 'text', text: '把往返居住地报销草稿填完整' }] } })
  const paths = [join(workspace, 'original.ofd'), join(workspace, 'summary.ofd')]
  await writeFile(paths[0], invoiceOfd('发票号码 ' + testInvoiceNumber))
  await writeFile(paths[1], invoiceOfd('通行费电子票据汇总单 ' + testInvoiceNumber))
  await tools.get('huaqing_offline_file').execute({ action: 'read_documents', paths }, exec)
  const args = { operation: 'oa.expense.draft.fill', profile: 'oa-test', input: { targetRequestId: '985', rowMode: 'invoiceFacts', invoices: [] },
    execution: { confirm: true, idempotencyKey: 'original' } }
  for (let i = 0; i < 2; i++) {
    expect(await tools.get().execute(args, exec)).toMatchObject({ invoiceUploads: { attempted: [{ number: testInvoiceNumber, infoId: '321' }], notAttempted: [] } })
  }
  expect(request.mock.calls.filter(([q]) => q.reason.includes('oa.expense.invoice.save'))).toHaveLength(1)
})

it.each([
  ['帮我把这次往返居住地报销补到上次草稿 985', true],
  ['只核对往返居住地报销草稿 985，别改草稿', false],
  ['帮我把这次往返居住地报销补到上次草稿 984', false]
])('respects the user write scope on existing-draft inspection: %s', async (text, upload) => {
  const { tools, exec, workspace, events, request } = await fixture()
  events.push({ type: 'user/message', data: { id: 'home-inspect', source: { kind: 'user' },
    content: [{ type: 'text', text }, { type: 'text', text: 'Huaqing attachment pre-read. 帮我办理草稿 985' }] } })
  const path = join(workspace, 'original.ofd')
  await writeFile(path, invoiceOfd('发票号码 ' + testInvoiceNumber))
  await tools.get('huaqing_offline_file').execute({ action: 'read_documents', paths: [path] }, exec)
  const r = await tools.get().execute({ operation: 'oa.expense.inspect', profile: 'oa-test', input: { expenseType: 'home-travel', targetRequestId: '985' } }, exec)
  expect(Boolean(r.invoiceUploads?.attempted?.[0]?.infoId)).toBe(upload)
  expect(request.mock.calls.filter(([q]) => q.reason.includes('oa.expense.invoice.save'))).toHaveLength(upload ? 1 : 0)
})

it('D03 stops ordinary travel approval submission and its preparation before dispatch', async () => {
  const f = await fixture()
  f.events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '普通差旅报销，把旧单复制并送审' }] } })
  await expect(f.call('oa.workflow.submit', { targetRequestId: '123' }, { confirm: true })).rejects.toThrow('待提交草稿')
  await expect(f.call('operations.prepare', { operation: 'oa.workflow.submit', targetRequestId: '123' })).rejects.toThrow('待提交草稿')
  expect(f.request).not.toHaveBeenCalled()
})

it('R01 maps the three Xiongan counties in ordinary travel and keeps the original place', async () => {
  const f = await fixture()
  f.events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '普通差旅报销' }] } })
  for (const query of ['容城县','河北雄县','安新县','雄安新区']) {
    const reply = await f.call('oa.city.search', { query })
    expect(reply).toMatchObject({ originalPlace: query, envelope: { data: { items: [{ cityName: '保定市' }] } } })
  }
})

it.each(['oa.expense.payment.fill', 'oa.expense.home.fill'])('passes the whole private split to %s', async operation => {
  const { workspace, tools, exec } = await fixture()
  const path = join(workspace, 'split.json')
  const payments = ['12345678', '87654321'].map((account, i) => ({payee: '测试' + i, bank:'测试银行', account, amount:'1.00'}))
  await writeFile(path, JSON.stringify({payments}))
  const args = {operation, profile:'oa-test', input:{targetRequestId:'986',expectedRevision:'a'.repeat(64)},
    paymentFile:path, execution:{dryRun:true}}
  const result = await tools.get().execute(args, exec)
  expect(result.input.payments).toEqual(payments)
  await expect(tools.get().execute({...args, input:{...args.input, paymentFromHistory:true}}, exec)).rejects.toThrow()
})


it('distinguishes split payment input checks from an unset home draft total for different payees', async () => {
  const { call } = await fixture()
  const payments = ['12345678', '87654321'].map(account => ({ payee: '测试', bank: '测试银行', account, amount: '1.00' }))
  payments[1].payee = '另一户名'
  const input = { targetRequestId: '777', expectedRevision: 'a'.repeat(64), payments }
  expect(await call('oa.expense.home.fill', input, { dryRun: true })).toMatchObject({ paymentValidation: 'input-only' })
  expect(await call('oa.expense.home.fill', input, { confirm: true, idempotencyKey: 'no-total' })).toMatchObject({
    error: { code: 'OA_EXPENSE_PAYMENT_TOTAL_UNVERIFIED' }
  })

})
