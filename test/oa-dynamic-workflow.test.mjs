import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { createHuaqingOaFixture } from './fixtures/huaqing-oa.mjs'

const root = resolve('.build/huaqing-cli')
const { runOperation } = await import(pathToFileURL(join(root, 'examples/node-process.mjs')).href)
const cleanup = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })
const field = (id, name, componentKey = 'Text', required = true, subFormId = '-1') => ({ id, name, dataKey: name, componentKey, required, subFormId, delete: false })
async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hq-dynamic-workflow-')))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const dynamic = { creates: [], saves: [], workflows: [
    { id: '17', name: '请假申请', formId: '27', fields: [field('101', '事由'), field('102', '日期', 'DateComponent')] },
    { id: '18', name: '采购申请', formId: '28', fields: [field('201', '采购用途')] }
  ] }
  const oa = await createHuaqingOaFixture(home, undefined, dynamic)
  cleanup.push(oa.close)
  const env = { ...process.env, ...oa.env, HUAQING_DESKTOP_CLI_ROOT: root, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
  const call = async (operation, input, execution) => {
    const result = await runOperation({ operation, input, execution, env, profile: oa.profile,
      cliPath: resolve('packages/hqharness-oa-cli/cli-entry.js'), timeoutMs: 15000 })
    return { ...result, fixtureRequests: oa.requests.slice(-8) }
  }
  const logged = await call('auth.login', { provider: 'oa' })
  expect(logged.envelope?.ok, JSON.stringify(logged)).toBe(true)
  const config = await readFile(oa.configPath, 'utf8')
  return { dynamic, oa, call, config }
}
const values = { workflowId: '17', fields: [{ fieldId: '101', value: '个人事务' }, { fieldId: '102', value: '2026-11-18' }] }
const ok = result => { expect(result.envelope?.ok, JSON.stringify(result)).toBe(true); return result.envelope.data }

it('discovers and creates two different workflows without any configured template or field allowlist', async () => {
  const f = await fixture()
  // A legacy specialist binding must not become the generic workflow target.
  const legacyConfig = JSON.parse(f.config)
  legacyConfig.connections['oa-test'].travelExpense = { workflowId: '999', formId: '1253299138274254854', bindingVerification: 'creatable-workflow' }
  f.config = JSON.stringify(legacyConfig)
  await writeFile(f.oa.configPath, f.config)
  f.dynamic.workflows[0].fields.push({ ...field('109', '已删除的历史字段'), delete: true })
  const search = ok(await f.call('oa.workflow.search', { keyword: '申请' }))
  expect(search.matchCount).toBe(2)
  const plan = ok(await f.call('oa.workflow.plan', { workflowName: '请假申请' }))
  expect(plan).toMatchObject({ workflowId: '17', formId: '27', automaticDraftSupported: true, blockers: [] })
  expect(plan.fields.map(field => [field.fieldId, field.label, field.writable])).toEqual([['101', '事由', true], ['102', '日期', true]])
  const draft = ok(await f.call('oa.workflow.draft.create', values, { confirm: true, idempotencyKey: 'leave-once' }))
  expect(draft).toMatchObject({ draftSaved: true, readback: 'live' })
  ok(await f.call('oa.workflow.draft.create', values, { confirm: true, idempotencyKey: 'leave-once' }))
  const purchase = ok(await f.call('oa.workflow.draft.create', { workflowId: '18', fields: [{ fieldId: '201', value: '测试采购用途' }] }, { confirm: true, idempotencyKey: 'purchase-once' }))
  expect(purchase.requestId).not.toBe(draft.requestId)
  expect(f.dynamic.creates).toHaveLength(2)
  expect(await readFile(f.oa.configPath, 'utf8')).toBe(f.config)
})

it('fills an owned draft with exact old values, preserves unrelated fields and never submits', async () => {
  const f = await fixture()
  const draft = ok(await f.call('oa.workflow.draft.create', values, { confirm: true, idempotencyKey: 'create' }))
  const patch = { workflowId: '17', requestId: draft.requestId, fields: [{ fieldId: '101', expected: '个人事务', value: '家庭事务' }] }
  const filled = ok(await f.call('oa.workflow.form.fill', patch, { confirm: true, idempotencyKey: 'fill' }))
  expect(filled).toMatchObject({ saved: true, readback: 'live' })
  expect(f.dynamic.creates[0].rows.map(row => row.content)).toEqual(['家庭事务', '2026-11-18'])
  const wrong = await f.call('oa.workflow.form.fill', patch, { confirm: true, idempotencyKey: 'wrong-old-value' })
  expect(wrong.envelope?.ok).toBe(false)
  expect(f.dynamic.saves).toHaveLength(1)
})

it('rejects ambiguous names, inaccessible workflows, wrong workflow fields and missing required fields before writes', async () => {
  const f = await fixture()
  f.dynamic.workflows[1].name = '请假申请'
  expect((await f.call('oa.workflow.plan', { workflowName: '请假申请' })).envelope?.error?.code).toBe('OA_WORKFLOW_RESOLVE_AMBIGUOUS')
  for (const [input, code] of [
    [{ ...values, workflowId: '99' }, 'OA_WORKFLOW_RESOLVE_NOT_FOUND'],
    [{ workflowId: '18', fields: values.fields }, 'OA_WORKFLOW_DRAFT_FIELD_NOT_ALLOWED'],
    [{ workflowId: '17', fields: [{ fieldId: '101', value: '缺少日期' }] }, 'OA_WORKFLOW_DRAFT_REQUIRED_FIELDS_MISSING']
  ]) expect((await f.call('oa.workflow.draft.create', input, { confirm: true, idempotencyKey: 'reject' })).envelope?.error?.code).toBe(code)
  expect(f.dynamic.creates).toHaveLength(0)
})

it('reports unsupported required controls and detail tables rather than substituting text', async () => {
  const f = await fixture()
  f.dynamic.workflows[0].fields.push(field('103', '出差人', 'User'), field('104', '明细金额', 'Text', true, '800'))
  const plan = ok(await f.call('oa.workflow.plan', { workflowId: '17' }))
  expect(plan.automaticDraftSupported).toBe(false)
  expect(plan.blockers).toEqual(['103:unsupported-control', '104:detail-table'])
  expect((await f.call('oa.workflow.draft.create', values, { confirm: true, idempotencyKey: 'unsupported' })).envelope?.ok).toBe(false)
  expect(f.dynamic.creates).toHaveLength(0)
})

it('rechecks live schema between prepare and apply', async () => {
  const f = await fixture()
  const prepared = ok(await f.call('operations.prepare', { operation: 'oa.workflow.draft.create', ...values }, { idempotencyKey: 'prepare' }))
  f.dynamic.workflows[0].fields[0].dataKey = 'changed-schema'
  const applied = await f.call('operations.apply', { executionId: prepared.execution.executionId, ...values }, { confirm: true })
  expect(applied.envelope?.ok).toBe(false)
  expect(f.dynamic.creates).toHaveLength(0)
})

it.each(['other-owner', 'submitted'])('refuses filling a %s draft', async state => {
  const f = await fixture()
  const draft = ok(await f.call('oa.workflow.draft.create', values, { confirm: true, idempotencyKey: 'create' }))
  if (state === 'other-owner') f.dynamic.creates[0].owner = '123'
  else f.dynamic.creates[0].status = '审批中'
  const result = await f.call('oa.workflow.form.fill', { workflowId: '17', requestId: draft.requestId, fields: [{ fieldId: '101', expected: '个人事务', value: '更改事由' }] }, { confirm: true, idempotencyKey: 'fill-denied' })
  expect(result.envelope?.ok).toBe(false)
  expect(f.dynamic.saves).toHaveLength(0)
})

it('requires confirmation before resolving or dispatching a write', async () => {
  const f = await fixture()
  const before = f.oa.requests.length
  const result = await f.call('oa.workflow.draft.create', values, { idempotencyKey: 'no-confirmation' })
  expect(result.envelope?.error?.code).toBe('CONFIRMATION_REQUIRED')
  expect(f.oa.requests).toHaveLength(before)
  expect(f.dynamic.creates).toHaveLength(0)
})

it('reconciles an uncertain creation without creating a second draft', async () => {
  const f = await fixture()
  f.dynamic.corruptReadback = true
  const execution = { confirm: true, idempotencyKey: 'uncertain-create' }
  const unknown = await f.call('oa.workflow.draft.create', values, execution)
  expect(unknown.exitCode, JSON.stringify(unknown)).toBe(11)
  const repeated = await f.call('oa.workflow.draft.create', values, execution)
  expect(repeated.exitCode).toBe(11)
  expect(f.dynamic.creates).toHaveLength(1)
  const executionId = unknown.envelope.error.details?.executionId ?? unknown.envelope.data?.executionId
  expect(executionId, JSON.stringify(unknown)).toBeTruthy()
  f.dynamic.corruptReadback = false
  const observed = ok(await f.call('operations.reconcile', { executionId, ...values }))
  expect(observed).toMatchObject({ readback: 'live', draftSaved: true })
  expect(f.dynamic.creates).toHaveLength(1)
})

it('retains travel title aliases without hiding other OA-authorized workflows from CLI search', async () => {
  const f = await fixture()
  f.dynamic.workflows.push(
    { id: '21', name: '差旅费报销(2026-09-02 15:55:02)', formId: '29', fields: [] },
    { id: '22', name: '差旅费汇总报销(2026-09-02 15:55:02)', formId: '30', fields: [] }
  )
  expect(ok(await f.call('oa.workflow.search', { keyword: '差旅报销' })).items.map(row => row.workflowId)).toEqual(['21'])
  expect(ok(await f.call('oa.workflow.search', { keyword: '差旅' })).items.map(row => row.workflowId)).toEqual(['21', '22'])
  expect(ok(await f.call('oa.workflow.search', { keyword: '采购申请' })).items.map(row => row.workflowId)).toEqual(['18'])
})
