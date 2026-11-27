import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { createHuaqingOaFixture } from './fixtures/huaqing-oa.mjs'

const root = resolve('.build/huaqing-cli')
const load = file => import(pathToFileURL(join(root, file)).href)
const { homeExpenseFormId, homeExpenseFieldMappings } = await load('dist/compat/oa-expense/home-expense-form.js')
const { expenseFormId, expenseFieldMappings, expenseApplicantOrganizationFields } = await load('dist/compat/oa-expense/expense-form.js')
const { searchHomeCities } = await load('dist/providers/oa/home-city.js')
const { runOperation } = await load('examples/node-process.mjs')
const cleanup = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })
const city = query => { const { optionId, content } = searchHomeCities({ query }).items[0]; return { optionId, content } }
const ok = result => { expect(result.envelope?.ok, JSON.stringify(result)).toBe(true); return result.envelope.data }

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hq-home-dynamic-')))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  const fields = Object.values(homeExpenseFieldMappings).map(({ fieldId: id, ...field }) => ({ id, ...field, name: field.dataKey, required: false, delete: false }))
  const dynamic = { creates: [], saves: [], workflows: [
    { id: '17', name: '往返居住地费用报销', formId: homeExpenseFormId, fields },
    { id: '18', name: '往返居住地费用汇总报销', formId: '28', fields: [{ id: '201', dataKey: 'summary', name: '汇总事由', componentKey: 'Text', subFormId: '-1', required: false, delete: false }] }
  ] }
  const oa = await createHuaqingOaFixture(home, undefined, dynamic)
  cleanup.push(oa.close)
  const material = join(home, 'support.pdf')
  await writeFile(material, '%PDF-1.4\n% Synthetic support document\n%%EOF\n')
  const env = { ...process.env, ...oa.env, HUAQING_DESKTOP_CLI_ROOT: root, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
  const call = (operation, input, execution, workflowId) => runOperation({ operation, input, execution,
    env: { ...env, ...(workflowId ? { HQHARNESS_OA_WORKFLOW_ID: workflowId } : {}) }, profile: oa.profile,
    cliPath: resolve('packages/hqharness-oa-cli/cli-entry.js'), timeoutMs: 15000 })
  ok(await call('auth.login', { provider: 'oa' }))
  const config = await readFile(oa.configPath, 'utf8')
  const input = { expenseType: 'home-travel', mode: 'incomplete', reimburseeName: oa.operatorName,
    applicationDate: '2026-11-18', reason: 'SYNTHETIC 往返居住地草稿测试',
    trips: [{ origin: city('保定市'), destination: city('天津市'), residence: city('天津市'), note: '雄安端=白洋淀站' },
      { origin: city('天津市'), destination: city('保定市'), residence: city('天津市'), note: '雄安端=容城县' }],
    materials: [{ path: material, kind: 'support' }] }
  return { oa, dynamic, call, config, input }
}

it('filters out summary and unrelated workflows and saves the home draft without an explicit selector', async () => {
  const f = await fixture()
  const execution = { confirm: true, idempotencyKey: 'home-once' }
  f.dynamic.workflows.push(
    { ...f.dynamic.workflows[0], id: '21', name: '居住地补贴报销' },
    { ...f.dynamic.workflows[0], id: '22', name: '差旅费报销' }
  )
  const input = f.input
  const result = ok(await f.call('oa.expense.home.draft', input, execution))
  expect(result).toMatchObject({ draftSaved: true, readback: 'live' })
  expect(f.dynamic.creates[0].flow.id).toBe('17')
  const residence = f.dynamic.creates[0].rows.find(row => row.fieldId === homeExpenseFieldMappings.residence.fieldId)
  expect(residence.dataOptions).toEqual([f.input.trips[0].residence])
  ok(await f.call('oa.expense.home.draft', input, execution))
  expect(f.dynamic.creates).toHaveLength(1)
  expect(f.dynamic.uploads).toHaveLength(1)
  expect(await readFile(f.oa.configPath, 'utf8')).toBe(f.config)
})

it('requires exact workflow selection when two compatible specialist workflows remain', async () => {
  const f = await fixture()
  f.dynamic.workflows.push({ ...f.dynamic.workflows[0], id: '19', name: '往返居住地费用报销（另一部门）' })
  const ambiguous = await f.call('oa.expense.home.draft', f.input, { confirm: true, idempotencyKey: 'ambiguous' })
  expect(ambiguous.envelope?.error?.code).toBe('OA_SPECIALIST_WORKFLOW_AMBIGUOUS')
  expect(f.dynamic.creates).toHaveLength(0)
  expect(f.dynamic.uploads ?? []).toHaveLength(0)
  ok(await f.call('oa.expense.home.draft', { ...f.input, workflowId: '19' }, { confirm: true, idempotencyKey: 'selected' }))
  expect(f.dynamic.creates[0].flow.id).toBe('19')
})

it('stops before upload or creation when residence is unknown', async () => {
  const f = await fixture()
  const input = { ...f.input, workflowId: '17', trips: f.input.trips.map(({ residence, ...rest }) => rest) }
  const result = await f.call('oa.expense.home.draft', input, { confirm: true, idempotencyKey: 'missing-facts' })
  expect(result.envelope.error.code).toBe('OA_HOME_RESIDENCE_MISMATCH')
  expect(f.dynamic.creates).toHaveLength(0)
  expect(f.dynamic.uploads ?? []).toHaveLength(0)
})

it('rejects wrong or inaccessible selectors and ignores obsolete configured workflow targets', async () => {
  const f = await fixture()
  for (const workflowId of ['18', '999']) {
    expect((await f.call('oa.expense.home.draft', { ...f.input, workflowId }, { confirm: true, idempotencyKey: 'wrong-' + workflowId })).envelope?.ok).toBe(false)
  }
  const config = JSON.parse(f.config)
  config.connections['oa-test'].homeTravelExpense = { workflowId: '999', formId: homeExpenseFormId, bindingRequestId: '123' }
  await writeFile(f.oa.configPath, JSON.stringify(config))
  ok(await f.call('oa.expense.home.draft', { ...f.input, workflowId: '17' }, { confirm: true, idempotencyKey: 'selected-live' }))
  expect(f.dynamic.creates).toHaveLength(1)
  expect(f.dynamic.creates[0].flow.id).toBe('17')
})

it('creates a timestamp-suffixed travel draft without configuration and requires selection for identical workflow names', async () => {
  const f = await fixture()
  const fields = Object.values({ ...expenseFieldMappings, ...expenseApplicantOrganizationFields }).map(({ fieldId: id, ...field }) => ({ id, ...field, name: field.dataKey, required: false, delete: false }))
  f.dynamic.workflows = ['37', '38'].map(id => ({ id, name: '差旅费报销(2026-09-02 15:55:02)', formId: expenseFormId, fields }))
  f.dynamic.organization = [{ id: '61', type: 'department', subcompanyid: '62' }, { id: '62', type: 'subcompany' }]
  const material = f.input.materials[0]
  const sha256 = createHash('sha256').update(await readFile(material.path)).digest('hex')
  const input = { mode: 'incomplete', fillApplicantOrganization: true, applicationProof:{ sha256, subcompanyId:'62' }, travelerName: f.oa.operatorName, applicationDate: '2026-11-18',
    reason: 'SYNTHETIC travel draft', destination: 'SYNTHETIC', materials: [{ ...material, sha256 }] }
  const execution = { confirm: true, idempotencyKey: 'selected-travel' }
  const ambiguous = await f.call('oa.expense.draft', input, execution)
  expect(ambiguous.envelope?.error?.code).toBe('OA_SPECIALIST_WORKFLOW_AMBIGUOUS')
  expect(f.dynamic.creates).toHaveLength(0)
  ok(await f.call('oa.expense.draft', input, execution, '38'))
  ok(await f.call('oa.expense.draft', input, execution, '38'))
  expect(f.dynamic.creates).toHaveLength(1)
  expect(f.dynamic.creates[0].flow.id).toBe('38')
  const differentTrip = await f.call('oa.expense.draft', { ...input, reason: 'A second trip' }, execution, '38')
  expect(differentTrip.envelope?.error?.code).toBe('IDEMPOTENCY_CONFLICT')
  expect(f.dynamic.creates).toHaveLength(1)
  expect(await readFile(f.oa.configPath, 'utf8')).toBe(f.config)
})

it('saves different named payees on one reconciled home draft and preserves its traveler', async () => {
  const f = await fixture()
  f.dynamic.workflows[0].id = (await load('dist/compat/oa-expense/home-expense-form.js')).homeExpenseWorkflowId
  const created = ok(await f.call('oa.expense.home.draft', f.input, { confirm: true, idempotencyKey: 'split-base' }))
  const targetRequestId = created.requestId
  const fields = homeExpenseFieldMappings
  const draft = f.dynamic.creates[0]
  for (const [field, index, amount] of [[fields.rowTotal, 1, '7.00'], [fields.rowTotal, 2, '5.00'], [fields.totalAmount, null, '12.00']]) {
    const existing = draft.rows.find(r => r.fieldId === field.fieldId && Number(r.dataIndex ?? 0) === (index ?? 0))
    if (existing) existing.content = amount
    else draft.rows.push({ fieldId: field.fieldId, subFormId: field.subFormId, dataIndex: index, content: amount, dataOptions: [] })
  }
  const inspect = async () => ok(await f.call('oa.expense.inspect', { targetRequestId, expenseType: 'home-travel', includeFillStatus: true }))
  const before = await inspect()
  const payments = [
    { payee: '测试甲', bank: '验收银行', account: '000011111111', amount: '8.00' },
    { payee: '测试乙', bank: '验收银行', account: '000022222222', amount: '4.00' }
  ]
  const input = { targetRequestId, expectedRevision: before.revision, payments }
  const wrong = await f.call('oa.expense.home.fill', { ...input, payments: [payments[0], { ...payments[1], amount: '3.99' }] },
    { confirm: true, idempotencyKey: 'split-cent' })
  expect(wrong.envelope?.error?.code).toBe('OA_EXPENSE_PAYMENT_SPLIT_CONFLICT')
  expect(f.dynamic.saves).toHaveLength(0)
  const saved = ok(await f.call('oa.expense.home.fill', input, { confirm: true, idempotencyKey: 'split-confirmed' }))
  expect(saved.readback).toBe('live')
  expect((await inspect()).revision).toBe(saved.revision)
  for (const [i, payment] of payments.entries()) {
    for (const [name, value] of Object.entries(payment)) {
      const field = fields[name === 'amount' ? 'paymentAmount' : name]
      expect(draft.rows.find(r => r.fieldId === field.fieldId && Number(r.dataIndex) === i + 1)?.content).toBe(value)
    }
  }
  const travelers = draft.rows.filter(r => r.fieldId === fields.reimbursee.fieldId)
  expect(travelers.map(r => r.dataOptions[0].optionId)).toEqual([f.oa.operatorId, f.oa.operatorId])
})
