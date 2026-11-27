import { createHash } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { createDraftFill } from '../packages/hqharness-oa-cli/draft-fill.js'
import { createHuaqingOaFixture } from './fixtures/huaqing-oa.mjs'

const root = resolve('.build/huaqing-cli')
const load = file => import(pathToFileURL(join(root, 'dist', file)).href)
const complete = await load('compat/oa-expense/expense-complete-form.js')
const { expenseFormId } = await load('compat/oa-expense/expense-form.js')
const { searchHomeCities } = await load('providers/oa/home-city.js')
const { runOperation } = await import(pathToFileURL(join(root, 'examples/node-process.mjs')).href)
const { OaResourceState } = await load('providers/oa/resource-state.js')
const { hashWriteInput } = await load('runtime/write-execution.js')
const extension = await createDraftFill(root)
const mapping = complete.expenseCompleteFieldMappings
const placeholder = { fieldId: '1261248478487396358', dataKey: 'fpmx', componentKey: 'Text', subFormId: mapping.traveler.subFormId }
const homes = []
const fixtures = []
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.close()))
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})
const city = query => { const { optionId, content } = searchHomeCities({ query }).items[0]; return { optionId, content } }
function facts(travelerId = '9007199254740993123') {
  return { targetRequestId: '9007199254740993999', expectedRevision: 'a'.repeat(64), travelerId,
    expectedTotal: '340.00', payments: [{ payee: 'Synthetic Employee', bank: 'Synthetic Bank', account: 'SYNTHETIC_ACCOUNT', amount: '340.00' }],
    days: ['2026-05-18', '2026-05-19'].map(date => ({ date, departureTime: date + ' 00', arrivalTime: date + ' 00',
      origin: city('北京市'), destination: city('深圳市'), transport: '飞机/驻留', note: '00时占位已获测试授权', subsidy: { amount: '20.00', policyBasis: 'Synthetic explicit policy' } })),
    invoices: [{ number: '26317000000000000017', date: '2026-05-21', buyer: 'Synthetic Buyer', totalAmount: '200.00', claimedAmount: '200.00', description: '交通', category: 'transport', allocations: [{ date: '2026-05-18', amount: '200.00' }] },
      { number: '26317000000000000018', date: '2026-05-21', buyer: 'Synthetic Buyer', totalAmount: '100.00', claimedAmount: '100.00', description: '住宿', category: 'lodging', stay: { checkIn: '2026-05-18', checkOut: '2026-05-20' }, allocations: [{ date: '2026-05-18', amount: '50.00' }, { date: '2026-05-19', amount: '50.00' }] }]
  }
}
async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hq-draft-fill-')))
  homes.push(home)
  const draft = { mapping, blankFields: [placeholder, mapping.buyer], formId: expenseFormId, saves: [], rows: [
    { fieldId: mapping.traveler.fieldId, subFormId: mapping.traveler.subFormId, dataIndex: 1, rowId: '2001', content: null, dataOptions: [{ optionId: '9007199254740993123', type: 'user' }] },
    { fieldId: mapping.attachments.fieldId, subFormId: '-1', content: null, dataOptions: [{ optionId: 'SYNTHETIC_SUPPORT' }] },
    { fieldId: mapping.reason.fieldId, subFormId: '-1', content: 'Original purpose', dataOptions: [] }
  ] }
  const oa = await createHuaqingOaFixture(home, draft)
  const connection = JSON.parse(await readFile(oa.configPath, 'utf8'))
  delete connection.connections[oa.profile].travelExpense
  await writeFile(oa.configPath, JSON.stringify(connection))
  fixtures.push(oa)
  const env = { ...process.env, ...oa.env, HUAQING_DESKTOP_CLI_ROOT: root, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
  const call = (operation, input, execution, extraEnv) => runOperation({ operation, input, execution, env: { ...env, ...extraEnv }, profile: oa.profile,
    cliPath: resolve('packages/hqharness-oa-cli/cli-entry.js'), timeoutMs: 15000 })
  const logged = await call('auth.login', { provider: 'oa' })
  expect(logged.envelope?.ok, JSON.stringify(logged)).toBe(true)
  const inspect = await call('oa.expense.inspect', { targetRequestId: oa.requestId })
  expect(inspect.envelope?.ok, JSON.stringify(inspect)).toBe(true)
  const input = { ...facts(oa.operatorId), targetRequestId: oa.requestId, expectedRevision: inspect.envelope.data.revision }
  return { draft, oa, call, input }
}

it('rejects mismatched totals, hotel nights, forged cities and invoice entity IDs before writing', () => {
  const original = facts()
  expect(extension.parse(original)).toEqual(original)
  for (const change of [value => { value.expectedTotal = '341.00' }, value => { value.invoices[1].stay.checkOut = '2026-05-19' },
    value => { value.days[0].origin.optionId = value.days[0].destination.optionId }, value => { value.invoices[0].infoId = '123' },
    value => { value.days[0].departureTime = '2026-05-18 25' }]) {
    const changed = structuredClone(original); change(changed)
    expect(() => extension.parse(changed)).toThrow()
  }
})

it('writes every text invoice and derives daily amounts without writing entities or readonly buyer fields', () => {
  const patch = extension.form(extension.parse(facts()))
  const get = (name, row) => patch.dataDetails.find(field => field.fieldId === mapping[name].fieldId && field.dataIndex === row)?.content
  expect(get('rowTotal', 1)).toBe('270.00')
  expect(get('rowTotal', 2)).toBe('70.00')
  expect(get('documentCount', 1)).toBe('1')
  expect(get('documentCount', 2)).toBe('0')
  expect(get('description', 1)).toContain('26317000000000000017；购买方Synthetic Buyer；待关联')
  expect(patch.dataDetails.some(row => [mapping.invoice.fieldId, mapping.buyer.fieldId, mapping.attachments.fieldId].includes(row.fieldId))).toBe(false)
})

it('saves via the actual CLI process, independently reads all fields, preserves attachments and caches repeats', async () => {
  const { draft, call, input } = await fixture()
  draft.afterSave = () => {
    for (const row of draft.rows) if (row.fieldId === mapping.traveler.fieldId) row.dataOptions = row.dataOptions.map(option => ({ ...option, type: null }))
  }
  input.payments = [
    { payee: 'Synthetic Payee A', bank: 'Synthetic Bank', account: '11111111', amount: '120.00' },
    { payee: 'Synthetic Payee B', bank: 'Synthetic Bank', account: '22222222', amount: '220.00' }
  ]
  const execution = { confirm: true, idempotencyKey: 'synthetic-complete-draft' }
  const saved = await call('oa.expense.draft.fill', input, execution)
  expect(saved.envelope?.ok, JSON.stringify(saved)).toBe(true)
  expect(saved.envelope.data).toMatchObject({ draftFieldsSaved: true, readback: 'live', invoiceEntitiesLinked: false, readyToSubmit: false, totalAmount: '340.00', preservedFieldsMatched: true })
  expect(draft.saves).toHaveLength(1)
  expect(draft.rows.find(row => row.fieldId === mapping.attachments.fieldId).dataOptions).toEqual([{ optionId: 'SYNTHETIC_SUPPORT' }])
  expect(draft.rows.find(row => row.fieldId === mapping.reason.fieldId).content).toBe('Original purpose')
  expect(draft.rows.filter(row => row.fieldId === mapping.payee.fieldId).map(row => row.content)).toEqual(['Synthetic Payee A', 'Synthetic Payee B'])
  const cached = await call('oa.expense.draft.fill', input, execution)
  expect(cached.envelope?.data.readback, JSON.stringify(cached)).toBe('cached')
  expect(draft.saves).toHaveLength(1)
  const conflicting = await call('oa.expense.draft.fill', { ...input, expectedTotal: '341.00' }, execution)
  expect(conflicting.envelope?.ok).toBe(false)
  expect(draft.saves).toHaveLength(1)
}, 20000)

it('accepts omitted Employee readback hints but rejects a changed identity or an explicit wrong discriminator', () => {
  const patch = extension.form(extension.parse(facts()))
  const rows = structuredClone(patch.dataDetails.map(row => ({ ...row, subFormId: Object.values(mapping).find(field => field.fieldId === row.fieldId).subFormId, dataOptions: row.dataOptions ?? [], content: row.content ?? null })))
  const traveler = rows.find(row => row.fieldId === mapping.traveler.fieldId)
  traveler.dataOptions[0].type = null
  expect(() => extension.verify({ rows }, patch)).not.toThrow()
  traveler.dataOptions[0].optionId = '999'
  expect(() => extension.verify({ rows }, patch)).toThrow()
  traveler.dataOptions[0].optionId = facts().travelerId
  traveler.dataOptions[0].type = 'department'
  expect(() => extension.verify({ rows }, patch)).toThrow()
})

it('normalizes only generated empty template cells and still detects readonly data or unknown field changes', () => {
  const patch = extension.form(extension.parse(facts()))
  const snapshot = { targetRequestId: facts().targetRequestId, operatorId: facts().travelerId, formId: expenseFormId, workflowId: '17', formDataId: '501', rows: [] }
  const before = extension.preserved(snapshot, patch)
  const buyer = { fieldId: mapping.buyer.fieldId, subFormId: mapping.buyer.subFormId, dataIndex: 1, content: null, dataOptions: [], extra: {} }
  snapshot.rows.push(buyer)
  expect(extension.preserved(snapshot, patch)).toBe(before)
  buyer.content = 'Changed readonly buyer'
  expect(extension.preserved(snapshot, patch)).not.toBe(before)
  buyer.content = null
  snapshot.rows.push({ ...buyer, fieldId: '999999' })
  expect(extension.preserved(snapshot, patch)).not.toBe(before)
})

it('does not dispatch on revision conflict and preserves an uncertain save until read-only reconciliation', async () => {
  const { draft, call, input } = await fixture()
  const conflict = await call('oa.expense.draft.fill', { ...input, expectedRevision: 'b'.repeat(64) }, { confirm: true, idempotencyKey: 'stale' })
  expect(conflict.envelope?.error.code, JSON.stringify(conflict)).toBe('OA_DRAFT_FILL_REVISION_CONFLICT')
  expect(draft.saves).toHaveLength(0)
  draft.afterSave = () => { draft.rows.find(row => row.fieldId === mapping.rowTotal.fieldId).content = '999.00' }
  const execution = { confirm: true, idempotencyKey: 'unknown-result' }
  const unknown = await call('oa.expense.draft.fill', input, execution)
  expect(unknown.exitCode, JSON.stringify(unknown)).toBe(11)
  const repeated = await call('oa.expense.draft.fill', input, execution)
  expect(repeated.exitCode).toBe(11)
  expect(draft.saves).toHaveLength(1)
  const executionId = unknown.envelope.error.details?.executionId ?? unknown.envelope.data?.executionId
  expect(executionId, JSON.stringify(unknown)).toBeTruthy()
  draft.rows.find(row => row.fieldId === mapping.rowTotal.fieldId).content = '270.00'
  const recovered = await call('operations.reconcile', { ...input, executionId })
  expect(recovered.envelope?.ok, JSON.stringify(recovered)).toBe(true)
  expect(recovered.envelope.data).toMatchObject({ draftFieldsSaved: true, readback: 'live', preservedFieldsMatched: true })
  expect(draft.saves).toHaveLength(1)
}, 20000)

it('preserves uncertain invoice admission locks, serializes draft saves and blocks uncertain form writes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hq-draft-claims-'))
  homes.push(home)
  const state = new OaResourceState(home)
  const scope = { profile: 'synthetic', provider: 'oa', connection: 'synthetic', operatorId: '1001' }, app = 'a'.repeat(64), target = '10001'
  let count = 0
  const begin = operation => {
    const prepared = state.prepareExecution({ scope, operation, operationVersion: '1', inputHash: 'c'.repeat(64), idempotencyKey: `synthetic-${++count}` }).execution
    return { id: prepared.executionId, claim: state.claimExecution(scope, prepared.executionId, prepared.inputHash, prepared.operationVersion) }
  }
  try {
    const admission = begin('oa.expense.invoice.save')
    state.claimExpenseResources(app, admission.id, target, [{ kind: 'invoice', resourceKey: hashWriteInput(['invoice', '26317000000000000017']) }])
    state.startStep(admission.claim, 'invoice-original-upload')
    state.finishStepWithReceipts(admission.claim, 'invoice-original-upload', ['601'])
    state.startStep(admission.claim, 'invoice-preview')
    state.finishStep(admission.claim, 'invoice-preview', { status: 'succeeded' })
    state.startStep(admission.claim, 'invoice-save')
    state.finishExecution(admission.claim, { status: 'uncertain', errorCode: 'WRITE_EXECUTION_UNCERTAIN' })
    state.markExpenseResourcesUncertain(app, admission.id, target)
    const original = state.expenseResourceRows(app, admission.id, target)
    expect(original).toHaveLength(2)
    const save = begin('oa.expense.draft.fill')
    state.claimExpenseResources(app, save.id, target, [])
    const concurrent = begin('oa.expense.draft.fill')
    expect(() => state.claimExpenseResources(app, concurrent.id, target, [])).toThrow(expect.objectContaining({ code: 'OA_EXPENSE_RESOURCE_CONFLICT' }))
    state.startStep(save.claim, 'save-form-data')
    state.finishStep(save.claim, 'save-form-data', { status: 'succeeded', objectId: target })
    state.releaseVerifiedDraftPatchResources(app, save.id, target)
    state.finishExecution(save.claim, { status: 'succeeded', objectId: target })
    expect(state.expenseResourceRows(app, admission.id, target)).toEqual(original)
    expect(state.getExecution(scope, { executionId: admission.id }).status).toBe('uncertain')

    const formWrite = begin('oa.expense.complete'), otherTarget = '10002'
    state.claimExpenseResources(app, formWrite.id, otherTarget, [])
    state.startStep(formWrite.claim, 'complete-form-data')
    state.finishExecution(formWrite.claim, { status: 'uncertain', errorCode: 'WRITE_EXECUTION_UNCERTAIN' })
    state.markExpenseResourcesUncertain(app, formWrite.id, otherTarget)
    const forbidden = begin('oa.expense.draft.fill')
    expect(() => state.claimExpenseResources(app, forbidden.id, otherTarget, [])).toThrow(expect.objectContaining({ code: 'OA_EXPENSE_RESOURCE_CONFLICT' }))
  } finally { state.close() }
})

it('saves verified fields with no arrival time or bank account, then retains a verified payment through another CLI process', async () => {
  const { draft, call, input, oa } = await fixture()
  delete input.payments
  delete input.days[0].arrivalTime
  const result = await call('oa.expense.draft.fill', input, { confirm: true, idempotencyKey: 'known-fields' })
  expect(result.envelope?.ok, JSON.stringify(result)).toBe(true)
  expect(result.envelope.data).toMatchObject({ draftFieldsSaved: true, readback: 'live' })
  expect(draft.rows.some(row => row.fieldId === mapping.invoiceAmount.fieldId && row.content === '200.00')).toBe(true)
  expect(draft.rows.some(row => row.fieldId === mapping.arrivalTime.fieldId && row.dataIndex === 1 && row.content)).toBe(false)
  expect(draft.rows.some(row => row.fieldId === mapping.bank.fieldId && row.content)).toBe(false)
  const revision = async () => (await call('oa.expense.inspect', { targetRequestId: oa.requestId })).envelope.data.revision
  const missing = await call('oa.expense.payment.fill', { targetRequestId: oa.requestId, expectedRevision: await revision() },
    { confirm: true, idempotencyKey: 'missing-known-account' }, { HQHARNESS_OA_PAYMENT_MEMORY_ONLY: '1' })
  expect(missing.envelope?.error?.code).toBe('OA_EXPENSE_PAYMENT_PREFERENCE_MISSING')
  expect(draft.saves).toHaveLength(1)
  const payment = { payee: oa.operatorName, bank: 'Synthetic Branch', account: '1234567890123456' }
  const paid = await call('oa.expense.payment.fill', { targetRequestId: oa.requestId, expectedRevision: await revision(), payment },
    { confirm: true, idempotencyKey: 'save-explicit-account' }, { HQHARNESS_OA_REMEMBER_PAYMENT: '1' })
  expect(paid.envelope?.ok, JSON.stringify(paid)).toBe(true)
  expect(paid.envelope.data).toMatchObject({ paymentPreference: 'saved', paymentSaved: true, readback: 'live' })
  expect(JSON.stringify(paid.envelope.data)).not.toContain(payment.account)

  const cells = ['payee', 'bank', 'account', 'paymentAmount'].map(name => mapping[name].fieldId)
  draft.rows = draft.rows.filter(row => !cells.includes(row.fieldId))
  const reused = await call('oa.expense.payment.fill', { targetRequestId: oa.requestId, expectedRevision: await revision() },
    { confirm: true, idempotencyKey: 'reuse-private-account' }, { HQHARNESS_OA_PAYMENT_MEMORY_ONLY: '1' })
  expect(reused.envelope?.ok, JSON.stringify(reused)).toBe(true)
  expect(reused.envelope.data).toMatchObject({ paymentPreference: 'reused', readback: 'live' })
  expect(draft.rows.find(row => row.fieldId === mapping.account.fieldId)?.content).toBe(payment.account)
  expect(JSON.stringify(reused.envelope.data)).not.toContain(payment.account)
}, 30000)

it('saves five unique tickets to five rows in each subform despite date gaps and two tickets on one day', async () => {
  const { draft, call, input } = await fixture()
  const dates = ['2026-09-19', '2026-09-20', '2026-09-25', '2026-09-27']
  input.days = dates.map((date, i) => ({ ...input.days[0], date, departureTime: `${date} 00`, arrivalTime: `${date} 00`,
    subsidy: { amount: i === 0 ? '20.00' : '0.00', policyBasis: 'Synthetic policy' } }))
  input.invoices = ['54.00', '11.00', '54.00', '68.00', '68.00'].map((value, i) => ({ ...input.invoices[0],
    number: `2631700000000000002${i}`, totalAmount: value, claimedAmount: value, date: dates.at(-1),
    allocations: [{ date: dates[Math.max(0, i - 1)], amount: value }] }))
  input.expectedTotal = input.payments[0].amount = '275.00'
  expect(() => extension.parse(input)).toThrow()
  input.rowMode = 'perInvoice'
  const repeated = structuredClone(input)
  repeated.invoices[1].number = repeated.invoices[0].number
  expect(() => extension.parse(repeated)).toThrow()
  const saved = await call('oa.expense.draft.fill', input, { confirm: true, idempotencyKey: 'synthetic-per-invoice' })
  expect(saved.envelope?.ok, JSON.stringify(saved)).toBe(true)
  expect(saved.envelope.data).toMatchObject({ readback: 'live', invoiceCount: 5, expenseRowCount: 5, totalAmount: '275.00' })
  expect(draft.saves).toHaveLength(1)
  const rows = name => draft.rows.filter(row => row.fieldId === mapping[name].fieldId).sort((a, b) => a.dataIndex - b.dataIndex)
  expect(rows('traveler').map(row => row.dataIndex)).toEqual([1, 2, 3, 4, 5])
  expect(rows('description').map(row => row.content.match(/票号(\d+)/u)?.[1])).toEqual(input.invoices.map(ticket => ticket.number))
  expect(rows('note').map(row => row.content.match(/票号(\d+)/u)?.[1])).toEqual(input.invoices.map(ticket => ticket.number))
  expect(rows('departureTime').map(row => row.content.slice(0, 10))).toEqual([dates[0], dates[0], ...dates.slice(1)])
  expect(rows('subsidyAmount').map(row => row.content)).toEqual(['20.00', '0.00', '0.00', '0.00', '0.00'])
  expect(rows('rowTotal').map(row => row.content)).toEqual(['74.00', '11.00', '54.00', '68.00', '68.00'])
  // A fresh CLI process has no conversation memory, so this checks OA row evidence.
  const appended = await call('oa.expense.invoice.link', { mode: 'invoice-link', targetRequestId: input.targetRequestId,
    expectedRevision: saved.envelope.data.revision, invoices: [{ infoId: '12345', number: input.invoices[0].number,
      date: input.invoices[0].date, buyer: input.invoices[0].buyer, claimedAmount: '54.00', totalAmount: '54.00', description: '测试' }] },
  { confirm: true, idempotencyKey: 'reject-append-after-filled' })
  expect(appended.envelope?.error?.code, JSON.stringify(appended)).toBe('HUAQING_OA_INVOICE_APPEND_BLOCKED')
  expect(draft.saves).toHaveLength(1)
  expect(rows('description')).toHaveLength(5)
}, 20000)

it('keeps one row for a multi-night hotel invoice and only counts the shared days once', () => {
  const patch = extension.form(extension.parse({ ...facts(), rowMode: 'perInvoice' }))
  const get = (name, index) => patch.dataDetails.find(row => row.fieldId === mapping[name].fieldId && row.dataIndex === index)?.content
  expect(get('lodgingAmount', 1)).toBe('0.00')
  expect(get('lodgingAmount', 2)).toBe('100.00')
  expect(get('lodgingAmount', 3)).toBeUndefined()
  expect(get('documentCount', 2)).toBe('0')
  expect(get('dayCount', 2)).toBe('1')
  expect(get('rowTotal', 1)).toBe('220.00')
  expect(get('rowTotal', 2)).toBe('120.00')
  expect(get('note', 2)).toContain('费用日期05-18/05-19')
})

it('returns a real dedicated-OA-upload format error for an original OFD without writing the draft', async () => {
  const { draft, call, oa } = await fixture()
  const path = join(tmpdir(), 'hq-test-original-' + oa.requestId + '.ofd')
  await writeFile(path, 'synthetic OFD')
  try {
    const result = await call('oa.invoice.upload', { kind: 'invoice', path, sha256: 'a'.repeat(64) },
      { confirm: true, idempotencyKey: 'try-original-once' })
    expect(result.envelope?.error?.code, JSON.stringify(result)).toBe('OA_ATTACHMENT_FORMAT_INVALID')
    expect(draft.saves).toHaveLength(0)
  } finally { await rm(path, { force: true }) }
})

function segmentInput(input, dates, specs) {
  input.rowMode = 'perSegment'
  input.days = dates.map(date => ({ date, note: '已核实行程或停留日', subsidy: { amount: '20.00', policyBasis: '测试已确认' } }))
  input.invoices = specs.map(([index, , , fare], i) => ({ ...input.invoices[0], number: `2631700000000000003${i}`,
    date: dates[index], totalAmount: fare, claimedAmount: fare, allocations: [{ date: dates[index], amount: fare }] }))
  input.segments = specs.map(([index, from, to, , time], i) => ({ invoiceNumber: input.invoices[i].number,
    departureDate: dates[index], arrivalDate: dates[index], departureTime: dates[index] + ' ' + time,
    origin: city(from), destination: city(to), transport: '火车', note: '测试分段' }))
  const sum = dates.length * 20 + specs.reduce((total, row) => total + Number(row[3]), 0)
  input.expectedTotal = input.payments[0].amount = sum.toFixed(2)
  return input
}

it('NKQT-159 saves four actual segments with days 1/1/4/1 and independently reads them back', async () => {
  const { draft, call, input } = await fixture()
  const dates = Array.from({length: 7}, (_, i) => `2026-09-0${i + 1}`)
  segmentInput(input, dates, [[0,'保定市','上海市','100.00','08'], [1,'上海市','深圳市','150.00','09'],
    [5,'深圳市','南京市','160.00','09'], [6,'南京市','保定市','90.00','10']])
  // The pinned OA city catalog exposes only city-level 保定 for this synthetic example.
  input.segments[0].note = '测试原文：雄安→上海'
  input.segments[3].note = '测试原文：南京→雄安'
  const result = await call('oa.expense.draft.fill', input, { confirm: true, idempotencyKey: 'nkqt-159' })
  expect(result.envelope?.ok, JSON.stringify(result)).toBe(true)
  expect(result.envelope.data).toMatchObject({ readback: 'live', expenseRowCount: 4, invoiceCount: 4, totalAmount: '640.00' })
  const values = field => draft.rows.filter(row => row.fieldId === mapping[field].fieldId).sort((a,b) => a.dataIndex - b.dataIndex).map(row => row.content)
  expect(values('dayCount')).toEqual(['1','1','4','1'])
  expect(values('subsidyAmount')).toEqual(['20.00','20.00','80.00','20.00'])
  expect(values('transportationAmount')).toEqual(['100.00','150.00','160.00','90.00'])
  expect(draft.saves).toHaveLength(1)
  const inspection = await call('oa.expense.inspect', { targetRequestId: input.targetRequestId })
  expect(inspection.envelope?.data?.travelRowIndices).toEqual([1,2,3,4])
}, 20000)

it('NKQT-158 separates original and extension or change tickets on the same day and rejects duplicate or merged ticket mappings', () => {
  const input = segmentInput(facts(), ['2026-09-01'], [[0,'北京市','上海市','100.00','08'], [0,'上海市','南京市','30.00','10']])
  const patch = extension.form(extension.parse(input))
  const field = (name, i) => patch.dataDetails.find(item => item.fieldId === mapping[name].fieldId && item.dataIndex === i)
  expect(field('origin', 1).dataOptions).toEqual([city('北京市')])
  expect(field('arrivalPlace', 1).dataOptions).toEqual([city('上海市')])
  expect(field('origin', 2).dataOptions).toEqual([city('上海市')])
  expect(field('arrivalPlace', 2).dataOptions).toEqual([city('南京市')])
  expect([field('dayCount', 1).content, field('dayCount', 2).content]).toEqual(['1','0'])
  expect([field('transportationAmount', 1).content, field('transportationAmount', 2).content]).toEqual(['100.00','30.00'])
  expect([field('rowTotal', 1).content, field('rowTotal', 2).content]).toEqual(['120.00','30.00'])
  expect(() => extension.parse({ ...input, segments: input.segments.slice(0,1) })).toThrow()
  const duplicate = structuredClone(input)
  duplicate.segments[1].invoiceNumber = duplicate.segments[0].invoiceNumber
  expect(() => extension.parse(duplicate)).toThrow()
})

it('uploads an original OFD through official OCR and links the real infoId to the existing row with independent readback', async () => {
  const { draft, call, input, oa } = await fixture()
  const ticket = input.invoices[0]
  ticket.totalAmount = '900.00'
  ticket.claimedAmount = ticket.allocations[0].amount = '0.00'
  input.expectedTotal = input.payments[0].amount = '140.00'
  const { number, buyer, date, totalAmount } = ticket
  const infoId = '9007199254740994111'
  draft.invoiceGateway = { number, buyer, date, totalAmount, infoId }
  const bytes = zipSync({ 'OFD.xml': strToU8('<OFD/>') })
  const path = join(resolve(oa.configPath, '..'), 'synthetic-original.ofd')
  await writeFile(path, bytes)
  const original = { targetRequestId: input.targetRequestId,
    material: { kind: 'invoice', source: 'oa-ocr', path, sha256: createHash('sha256').update(bytes).digest('hex') } }
  const execution = { confirm: true, idempotencyKey: 'official-ofd-admission' }
  const receipt = await call('oa.expense.invoice.save', original, execution)
  expect(receipt.envelope?.ok, JSON.stringify(receipt)).toBe(true)
  expect(receipt.envelope.data).toMatchObject({ invoiceSaved: true, infoId, readback: 'live', facts: { number, buyer, date, totalAmount } })
  const repeated = await call('oa.expense.invoice.save', original, execution)
  expect(repeated.envelope?.data?.facts, JSON.stringify(repeated)).toEqual(receipt.envelope.data.facts)
  expect(draft.invoiceGateway.uploaded).toBe(1)
  const verified = await call('oa.expense.invoice.verify', { targetRequestId: input.targetRequestId, invoice: { infoId, number, buyer, date, totalAmount } },
    { confirm: true, idempotencyKey: 'verify-native-entity' })
  expect(verified.envelope?.ok, JSON.stringify(verified)).toBe(true)
  expect(verified.envelope.data.verificationObserved).toBe(true)
  const filled = await call('oa.expense.draft.fill', { ...input, invoices: [{ ...ticket, ...receipt.envelope.data.facts }, ...input.invoices.slice(1)], rowMode: 'perInvoice' }, { confirm: true, idempotencyKey: 'save-detail-rows' })
  expect(filled.envelope?.ok, JSON.stringify(filled)).toBe(true)
  const linked = await call('oa.expense.invoice.link', { targetRequestId: input.targetRequestId, expectedRevision: filled.envelope.data.revision,
    mode: 'invoice-link', existingRowsOnly: true, invoices: [{ infoId, number, buyer, date, totalAmount, claimedAmount: ticket.claimedAmount, description: ticket.description }] },
  { confirm: true, idempotencyKey: 'bind-existing-row' })
  expect(linked.envelope?.ok, JSON.stringify(linked)).toBe(true)
  expect(linked.envelope.data).toMatchObject({ linkedToDraft: true, readback: 'live', preservedFieldsMatched: true, invoiceCount: 1 })
  expect(draft.rows.filter(row => row.fieldId === mapping.description.fieldId)).toHaveLength(2)
  expect(draft.rows.find(row => row.fieldId === mapping.invoice.fieldId && row.dataIndex === 1)?.dataOptions).toEqual([{ optionId: infoId }])
  expect(draft.rows.find(row => row.fieldId === mapping.description.fieldId && row.dataIndex === 1)?.content).toContain('；已关联')
  expect(draft.rows.find(row => row.fieldId === mapping.invoiceAmount.fieldId && row.dataIndex === 1)?.content).toBe('900.00')
  expect(draft.rows.find(row => row.fieldId === mapping.transportationAmount.fieldId && row.dataIndex === 1)?.content).toBe(ticket.claimedAmount)
  const inspected = await call('oa.expense.inspect', { targetRequestId: input.targetRequestId })
  expect(inspected.envelope.data.referencedInvoiceIds).toEqual([infoId])
  const state = new OaResourceState(oa.env.HUAQING_STATE_HOME, { readOnly: true })
  try {
    expect(state.db.prepare("SELECT COUNT(*) AS n FROM expense_resource_claim WHERE kind='invoice'").get().n).toBe(0)
  } finally { state.close() }
  const previous = await call('oa.expense.invoice.locate', { numbers: [number] })
  expect(previous.envelope?.data, JSON.stringify(previous)).toMatchObject({ status: 'confirmed', targetRequestId: input.targetRequestId, linkedNumbers: [number], pendingNumbers: [] })
  const mixed = await call('oa.expense.invoice.locate', { numbers: [number, '12345678901234567890'] })
  expect(mixed.envelope?.data).toMatchObject({ status: 'conflict', linkedNumbers: [number], pendingNumbers: ['12345678901234567890'] })
  draft.nextRequestId = '9007199254740993998'
  const verifyOnNew = key => call('oa.expense.invoice.verify', { targetRequestId: draft.nextRequestId, invoice: { infoId, number, buyer, date, totalAmount } },
    { confirm: true, idempotencyKey: key })
  expect((await verifyOnNew('open-old')).envelope?.error?.code).toBe('OA_EXPENSE_RESOURCE_CONFLICT')
  draft.historicalError = '1200312'
  expect((await verifyOnNew('denied-old')).envelope?.ok).toBe(false)
  draft.historicalError = '1200311'
  expect((await call('oa.expense.invoice.locate', { numbers: [number] })).envelope?.data?.status).toBe('no-claim')
  const recovered = await verifyOnNew('deleted-old')
  expect(recovered.envelope?.data, JSON.stringify(recovered)).toMatchObject({ verificationObserved: true, infoId })
  expect(draft.invoiceGateway.uploaded).toBe(1)
}, 45000)


it('saves only invoice facts on the same draft when travel dates are unavailable', async () => {
  const { call, input } = await fixture()
  const fields = { targetRequestId: input.targetRequestId, expectedRevision: input.expectedRevision,
    travelerId: input.travelerId, expectedTotal: '300.00', rowMode: 'invoiceFacts',
    invoices: input.invoices.map(({ number, date, buyer, totalAmount, claimedAmount, description }) =>
      ({ number, date, buyer, totalAmount, claimedAmount, description })) }
  expect(() => extension.parse({ ...fields, expectedTotal: '299.99' })).toThrow()
  expect(() => extension.parse({ ...fields, invoices: [fields.invoices[0], fields.invoices[0]] })).toThrow()
  const patch = extension.form(extension.parse(fields))
  expect(new Set(patch.dataDetails.map(c => c.fieldId))).toEqual(new Set([mapping.invoiceDate.fieldId, mapping.invoiceAmount.fieldId, mapping.description.fieldId]))
  const r = await call('oa.expense.draft.fill', fields, { confirm: true, idempotencyKey: 'verified-invoices-only' })
  expect(r.envelope?.data, JSON.stringify(r.envelope?.error)).toMatchObject({ invoiceCount: 2, expenseRowCount: 0, readback: 'live', preservedFieldsMatched: true })
})


it('uploads a genuine OFD supporting attachment and rejects a renamed file before dispatch', async () => {
  const { call, oa } = await fixture()
  const path = join(resolve(oa.configPath, '..'), 'support.ofd')
  await writeFile(path, '%PDF-1.7')
  const invalid = await call('oa.file.upload', { path }, { confirm: true, idempotencyKey: 'invalid-support' })
  expect(invalid.envelope?.ok).toBe(false)
  expect(oa.requests.filter(r => r.route === 'upload')).toHaveLength(0)
  await writeFile(path, zipSync({ 'OFD.xml': strToU8('<OFD/>') }))
  const actual = await call('oa.file.upload', { path }, { confirm: true, idempotencyKey: 'original-support' })
  expect(actual.envelope?.ok, JSON.stringify(actual)).toBe(true)
  expect(actual.envelope.data.fileId).toBe('OFD_SUPPORT')
  expect(oa.requests.filter(r => r.route === 'upload')).toHaveLength(1)
})

it('returns validated OA preview fields even when later admission fails without claiming an entity', async () => {
  const { draft, call, input, oa } = await fixture()
  const { number, buyer, date, totalAmount } = input.invoices[0]
  draft.invoiceGateway = { number, buyer, date, totalAmount, infoId: '9007199254740994111', failSave: true }
  const bytes = zipSync({ 'OFD.xml': strToU8('<OFD/>') })
  const path = join(resolve(oa.configPath, '..'), '发票.ofd')
  await writeFile(path, bytes)
  const report = await call('oa.expense.invoice.save', { targetRequestId: input.targetRequestId,
    material: { kind: 'invoice', source: 'oa-ocr', path, sha256: createHash('sha256').update(bytes).digest('hex') } },
    { confirm: true, idempotencyKey: 'preview-only' })
  expect(report.envelope?.ok).toBe(false)
  expect(report.envelope?.error?.recognizedInvoice, JSON.stringify(report)).toEqual({ number, buyer, date, totalAmount })
  expect(draft.invoiceGateway.uploaded).toBe(1)
})

it('writes half a day at an 80 yuan daily rate and preserves the checked subsidy total', () => {
  const input = facts()
  input.days[0].dayFraction = 0.5
  input.days[0].subsidy.amount = '40.00'
  input.expectedTotal = '360.00'
  delete input.payments
  const patch = extension.form(extension.parse(input))
  const amount = name => patch.dataDetails.find(row => row.fieldId === mapping[name].fieldId && row.dataIndex === 1)?.content
  expect([amount('dayCount'), amount('dailySubsidy'), amount('subsidyAmount')]).toEqual(['0.5', '80.00', '40.00'])
})

it('E10-ROUTE assigns the arrival day of an overnight rail segment to that segment even with a later trip', () => {
  const dates = ['2026-11-10','2026-11-11','2026-11-12']
  const input = segmentInput(facts(), dates, [[0,'北京市','上海市','100.00','23'],[2,'上海市','深圳市','50.00','09']])
  Object.assign(input.segments[0], { arrivalDate: dates[1], arrivalTime: dates[1] + ' 06' })
  const patch = extension.form(extension.parse(input))
  const column = name => patch.dataDetails.filter(row => row.fieldId === mapping[name].fieldId).map(row => row.content)
  expect(column('arrivalTime')).toEqual(['2026-11-11 06'])
  expect(column('dayCount')).toEqual(['2','1'])
  expect(column('rowTotal')).toEqual(['140.00','70.00'])
})

it('E10-MONEY retains per-person payment rows and rejects a one-cent difference before saving', () => {
  const input = facts()
  input.payments = [
    { payee: '测试甲', bank: '合成银行', account: 'TEST-A', amount: '200.00' },
    { payee: '测试乙', bank: '合成银行', account: 'TEST-B', amount: '140.00' }
  ]
  const patch = extension.form(extension.parse(input))
  expect(patch.dataDetails.filter(row => row.fieldId === mapping.payee.fieldId).map(row => row.content)).toEqual(['测试甲','测试乙'])
  input.payments[1].amount = '139.99'
  expect(() => extension.parse(input)).toThrow()
})

it('M02 uploads an E10 TXT support document by the ordinary multipart route', async () => {
  const { call, oa } = await fixture()
  const path = join(resolve(oa.configPath, '..'), 'support.txt')
  await writeFile(path, 'E10 ordinary support')
  const check = await call('oa.file.inspect', { paths: [path] })
  expect(check.envelope?.data?.files[0]).toMatchObject({ mediaType: 'text/plain', byteLength: 20 })
  const uploaded = await call('oa.file.upload', { path }, { confirm: true, idempotencyKey: 'txt-support' })
  expect(uploaded.envelope?.data).toMatchObject({ uploaded: true, fileId: 'TXT_SUPPORT' })
  expect(oa.requests.filter(item => item.route === 'upload')).toHaveLength(1)
})
