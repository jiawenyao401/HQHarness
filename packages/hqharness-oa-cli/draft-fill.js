import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { checkTravel } from './travel-check.js'
import { draftFillOperation } from './draft-fill-schema.js'

const contract = 'desktop-travel-draft-fields-v1'
const key = row => `${row.fieldId}:${row.dataIndex ?? 'main'}`
const format = value => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`
const cents = value => BigInt(value.replace('.', ''))
const calendar = value => /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value

/** Narrow adapter to the pinned CLI. All authentication, tracked execution,
 * sparse save, cancellation and recovery remain in the original CLI engine.
 */
export async function createDraftFill(root) {
  const load = file => import(pathToFileURL(join(root, 'dist', file)).href)
  const [{ Ajv }, { CliError }, { hashWriteInput }, { runExpenseDraftPatch }, complete, { readExpenseTargetSnapshot },
    { verifyOaOperator }, { OaFormReader }, { requireTravelExpenseBinding, expenseFormId }, { validateHomeCityOption }] = await Promise.all([
    import(pathToFileURL(join(root, 'node_modules/ajv/dist/ajv.js')).href), load('runtime/errors.js'),
    load('runtime/write-execution.js'), load('compat/oa-expense/expense-draft-patch.js'),
    load('compat/oa-expense/expense-complete-form.js'), load('compat/oa-expense/expense-amend-form.js'),
    load('providers/oa/identity.js'), load('providers/oa/form.js'), load('compat/oa-expense/expense-form.js'), load('providers/oa/home-city.js')
  ])
  const validateSchema = new Ajv({ allErrors: true, strict: true }).compile(draftFillOperation.inputSchema)
  const mapping = complete.expenseCompleteFieldMappings
  // These fixed template cells are materialized empty by OA when a detail row
  // is created. Non-empty content is always preserved, including readonly buyer.
  const travelPlaceholder = { fieldId: '1261248478487396358', dataKey: 'fpmx', componentKey: 'Text', subFormId: mapping.traveler.subFormId }
  const placeholders = [travelPlaceholder, mapping.buyer, mapping.invoice]
  const invalid = (code = 'OA_DRAFT_FILL_INPUT_INVALID') => { throw new CliError(code, 'Draft fields must match verified materials, exact totals, current revision and the configured editable travel form.', { exitCode: 6 }) }
  const checkedLedger = input => checkTravel({
    rowMode: input.rowMode,
    days: input.days.map(day => ({ date: day.date, subsidyAmount: day.subsidy.amount, subsidyBasis: day.subsidy.policyBasis })),
    invoices: input.invoices.map(({ number, category, totalAmount, claimedAmount, allocations, stay }) => ({ number, category, totalAmount, claimedAmount, allocations, ...(stay ? { stay } : {}) })),
    expectedReimbursementTotal: input.expectedTotal
  })
  function parse(raw) {
    if (!validateSchema(raw)) {
      const errors = validateSchema.errors.filter(err => err.keyword !== 'if').slice(0, 4)
      const fields = errors.map(err => [err.instancePath || '/', err.message, err.params.missingProperty ?? err.params.additionalProperty].filter(Boolean).join(' '))
      throw new CliError('OA_DRAFT_FILL_INPUT_INVALID', 'Draft field validation: ' + fields.join(', '), { exitCode: 6 })
    }
    const input = structuredClone(raw)
    if (input.rowMode === 'invoiceFacts') {
      const tickets = input.invoices
      if (new Set(tickets.map(t => t.number)).size !== tickets.length ||
          tickets.some(t => !calendar(t.date) || invoiceDescription(t).length > 100 ||
            cents(t.totalAmount) <= 0n || cents(t.claimedAmount) > cents(t.totalAmount)) ||
          tickets.reduce((sum, t) => sum + cents(t.claimedAmount), 0n) !== cents(input.expectedTotal)) invalid()
      return input
    }
    const ledger = checkedLedger(input)
    const perSegment = input.rowMode === 'perSegment'
    if (perSegment) validateSegments(input)
    else {
      if (input.segments || input.days.some(day => !day.origin || !day.destination || !day.transport)) invalid()
      for (const day of input.days) { validateHomeCityOption(day.origin); validateHomeCityOption(day.destination) }
    }
    const payments = input.payments ?? []
    if (!ledger.valid || input.days.some((day, i) => day.date !== ledger.days[i].date ||
      !calendar(day.date) || [day.departureTime, day.arrivalTime].some(time => time !== undefined &&
        (time.slice(0, 10) !== day.date || Number(time.slice(-2)) > 23)) ||
      (day.departureTime !== undefined && day.arrivalTime !== undefined && day.departureTime > day.arrivalTime) ||
      `${day.note}；补贴依据：${day.subsidy.policyBasis}`.length > 100) ||
      input.invoices.some(invoice => !calendar(invoice.date) || invoiceDescription(invoice).length > 100) ||
      payments.some(payment => payment.payee.trim().length === 0 || cents(payment.amount) <= 0n) ||
      (payments.length > 0 && payments.reduce((sum, payment) => sum + cents(payment.amount), 0n) !== cents(input.expectedTotal)) ||
      new Set(payments.map(payment => hashWriteInput([payment.payee, payment.bank, payment.account]))).size !== payments.length) invalid()
    return input
  }
  function invoiceDescription(invoice) { return `${invoice.description}；票号${invoice.number}；购买方${invoice.buyer}；待关联` }
  function validateSegments(input) {
    const segments = input.segments
    const tickets = new Map(input.invoices.filter(invoice => invoice.category === 'transport').map(invoice => [invoice.number, invoice]))
    const days = new Set(input.days.map(day => day.date))
    if (!segments || segments.length !== tickets.size || new Set(segments.map(segment => segment.invoiceNumber)).size !== segments.length) invalid()
    const validHour = (time, day) => time === undefined || time.slice(0, 10) === day && Number(time.slice(-2)) <= 23
    for (const [i, segment] of segments.entries()) {
      const invoice = tickets.get(segment.invoiceNumber)
      const previous = segments[i - 1]
      if (!invoice || invoice.allocations.length !== 1 || invoice.allocations[0].date !== segment.departureDate ||
          !calendar(segment.departureDate) || !calendar(segment.arrivalDate) || segment.arrivalDate < segment.departureDate ||
          !days.has(segment.departureDate) || !days.has(segment.arrivalDate) ||
          !validHour(segment.departureTime, segment.departureDate) || !validHour(segment.arrivalTime, segment.arrivalDate) ||
          (segment.departureTime && segment.arrivalTime && segment.departureTime > segment.arrivalTime) ||
          (previous && (previous.departureDate > segment.departureDate ||
            (previous.departureTime && segment.departureTime && previous.departureTime > segment.departureTime)))) invalid()
      validateHomeCityOption(segment.origin)
      validateHomeCityOption(segment.destination)
      if (segment.origin.optionId === segment.destination.optionId && /^\s*(?:驻留|停留|无行程|无交通|无)\s*$/u.test(segment.transport)) invalid()
    }
  }
  function segmentExpenseRows(input) {
    const tickets = new Map(input.invoices.map(invoice => [invoice.number, invoice]))
    const rows = input.segments.map(segment => ({ segment, days: [], expenses: { transport: cents(tickets.get(segment.invoiceNumber).claimedAmount), lodging: 0n, other: 0n } }))
    // Attribute a travel day to the first segment covering it, including overnight arrivals.
    const owner = date => rows.find(({ segment }) => segment.departureDate <= date && date <= segment.arrivalDate)
      ?? rows.find(({ segment }) => segment.departureDate > date) ?? rows.at(-1)
    for (const day of input.days) owner(day.date).days.push(day)
    for (const ticket of input.invoices) {
      if (ticket.category !== 'transport') {
        const date = ticket.allocations.map(item => item.date).sort()[0]
        owner(date).expenses[ticket.category] += cents(ticket.claimedAmount)
      }
    }
    return rows.map(({segment, days, expenses}) => {
      const subsidy = days.reduce((sum, day) => sum + cents(day.subsidy.amount), 0n)
      const note = [`票号${segment.invoiceNumber}`, `${segment.departureDate}→${segment.arrivalDate}`,
        ...(days.length > 1 ? [`覆盖${days.length}个自然日（${days[0].date.slice(5)}至${days.at(-1).date.slice(5)}）`] : []), segment.note].join('；')
      return { day: segment, days, note: note.length > 100 ? note.slice(0, 99).replace(/[\uD800-\uDBFF]$/u, '') + '…' : note,
        amounts: { transport: format(expenses.transport), lodging: format(expenses.lodging), other: format(expenses.other),
          transportInvoiceCount: 1, subsidy: format(subsidy), total: format(expenses.transport + expenses.lodging + expenses.other + subsidy) } }
    })
  }
  function invoiceExpenseRows(input) {
    const days = new Map(input.days.map(day => [day.date, day]))
    const rows = input.invoices.map(invoice => {
      const dates = invoice.allocations.map(allocation => allocation.date).sort()
      return { invoice, dates, day: days.get(dates[0]), days: [] }
    })
    // Count each verified day and its subsidy once. Prefer a row anchored on
    // that date, then a covering ticket. A subsidy without a ticket on that
    // day is included alongside the nearest ticket without adding a row.
    for (const day of input.days) {
      const owner = rows.find(row => row.day.date === day.date) ?? rows.find(row => row.dates.includes(day.date)) ??
        rows.reduce((best, row) => Math.abs(Date.parse(row.day.date) - Date.parse(day.date)) <
          Math.abs(Date.parse(best.day.date) - Date.parse(day.date)) ? row : best)
      owner.days.push(day)
    }
    return rows.map(({ invoice, dates, day, days }) => {
      const subsidy = days.reduce((sum, date) => sum + cents(date.subsidy.amount), 0n)
      const extraDays = days.filter(item => item.date !== day.date)
      const dateLabel = date => date.slice(5)
      const summarize = list => list.length > 2 ? `${dateLabel(list[0])}至${dateLabel(list.at(-1))}（${list.length}天）` : list.map(dateLabel).join('/')
      const facts = [`票号${invoice.number}`, ...(!day.departureTime && !day.arrivalTime ? [`行程日${day.date}`] : []), ...(dates.length > 1 ? [`费用日期${summarize(dates)}`] : []),
        ...(extraDays.length ? [`另计${summarize(extraDays.map(item => item.date))}天数/补贴`] : [])].join('；')
      const narrative = [day.note, ...(subsidy ? [`补贴依据：${[...new Set(days.filter(item => cents(item.subsidy.amount) > 0n).map(item => item.subsidy.policyBasis))].join('/')}`] : [])].join('；')
      const room = 100 - facts.length - 1
      const note = `${facts}；${narrative.length > room ? `${narrative.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/u, '')}…` : narrative}`
      return { day, days, note, amounts: { transport: '0.00', lodging: '0.00', other: '0.00',
        [invoice.category]: invoice.claimedAmount, transportInvoiceCount: Number(invoice.category === 'transport'),
        subsidy: format(subsidy), total: format(cents(invoice.claimedAmount) + subsidy) } }
    })
  }
  function form(input) {
    const dataDetails = []
    const content = (name, value, dataIndex) => dataDetails.push({ fieldId: mapping[name].fieldId, ...(dataIndex ? { dataIndex } : {}), content: value })
    const options = (name, value, dataIndex) => dataDetails.push({ fieldId: mapping[name].fieldId, dataIndex, dataOptions: value })
    input.invoices.forEach((invoice, i) => {
      content('invoiceDate', invoice.date, i + 1)
      content('invoiceAmount', invoice.totalAmount, i + 1)
      content('description', invoiceDescription(invoice), i + 1)
    })
    if (input.rowMode === 'invoiceFacts') return { formId: expenseFormId, module: 'workflow', dataDetails }
    const ledger = checkedLedger(input)
    content('totalAmount', ledger.reimbursementTotal)
    const payments = input.payments ?? []
    payments.forEach((payment, i) => {
      for (const [name, value] of Object.entries({ payee: payment.payee, bank: payment.bank, account: payment.account, paymentAmount: payment.amount })) content(name, value, i + 1)
    })
    const dayRows = input.rowMode === 'perSegment' ? segmentExpenseRows(input) : input.rowMode === 'perInvoice' ? invoiceExpenseRows(input) : input.days.map((day, i) => {
      const amounts = ledger.days[i]
      return { day, amounts, days: [day], note: `${day.note}；补贴依据：${day.subsidy.policyBasis}` }
    })
    dayRows.forEach(({ day, amounts, days, note }, i) => {
      const row = i + 1
      options('traveler', [{ optionId: input.travelerId, type: 'user' }], row)
      options('origin', [day.origin], row)
      options('arrivalPlace', [day.destination], row)
      const dayCount = days.reduce((sum, item) => sum + (item.dayFraction ?? 1), 0)
      const rates = new Set(days.map(item => format(cents(item.subsidy.amount) * (item.dayFraction === 0.5 ? 2n : 1n))))
      for (const [name, value] of Object.entries({ departureTime: day.departureTime, arrivalTime: day.arrivalTime, transport: day.transport,
        documentCount: String(amounts.transportInvoiceCount), transportationAmount: amounts.transport, lodgingAmount: amounts.lodging,
        localTransportAmount: '0.00', otherAmount: amounts.other, dayCount: String(dayCount),
        dailySubsidy: rates.size > 1 ? undefined : (rates.values().next().value ?? '0.00'),
        subsidyAmount: amounts.subsidy, rowTotal: amounts.total, note })) {
        if (value !== undefined) content(name, value, row)
      }
    })
    if (dataDetails.length > 1000) invalid()
    return { formId: expenseFormId, module: 'workflow', dataDetails }
  }
  function verify(snapshot, patch) {
    const fields = new Set(patch.dataDetails.map(row => row.fieldId))
    const rows = snapshot.rows.filter(row => fields.has(row.fieldId))
    // OA accepts the Employee write hint "user", but returns type:null on
    // real Employee selections. Identity is the exact optionId in this fixed
    // Employee field; an explicit conflicting discriminator remains invalid.
    if (rows.some(row => row.fieldId === mapping.traveler.fieldId && row.dataOptions.some(option => option.type != null && option.type !== 'user'))) invalid('OA_DRAFT_FILL_TRAVELER_READBACK')
    const expected = { ...patch, dataDetails: patch.dataDetails.map(row => row.fieldId === mapping.traveler.fieldId
      ? { ...row, dataOptions: row.dataOptions.map(({ type: _type, ...option }) => option) } : row) }
    complete.verifyExpenseCompleteRows(rows, expected)
  }
  function preserved(snapshot, patch) {
    const controlled = new Set(patch.dataDetails.map(key))
    const emptyPlaceholder = row => placeholders.some(field => field.fieldId === row.fieldId && field.subFormId === row.subFormId) &&
      (row.content === null || row.content === '') && !row.dataOptions.length && !Object.keys(row.extra).length &&
      patch.dataDetails.some(field => field.dataIndex === row.dataIndex && Object.values(mapping).some(definition => definition.fieldId === field.fieldId && definition.subFormId === row.subFormId))
    return hashWriteInput({ contract, targetRequestId: snapshot.targetRequestId, operatorId: snapshot.operatorId,
      formId: snapshot.formId, workflowId: snapshot.workflowId, formDataId: snapshot.formDataId,
      rows: snapshot.rows.filter(row => !controlled.has(key(row)) && !emptyPlaceholder(row)),
      extra: snapshot.rows.filter(row => controlled.has(key(row)) && Object.keys(row.extra).length).map(row => ({ key: key(row), extra: row.extra })) })
  }
  async function read(client, operator, input, editable) {
    const raw = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest', query: operator.query({ requestId: input.targetRequestId }) }, { signal: client.budget.signal, preserveNumbers: true })
    return readExpenseTargetSnapshot(raw, input.targetRequestId, operator.operatorId, requireTravelExpenseBinding(client.profile), { requireEditable: editable })
  }
  const digest = (input, target, version) => hashWriteInput({ contract, input, target, version })
  const fingerprint = (target, metadata, snapshot, patch) => hashWriteInput({ contract, target, metadata, preserved: preserved(snapshot, patch) })
  async function preflight(client, input, after) {
    const operator = await verifyOaOperator(client), target = requireTravelExpenseBinding(client.profile), patch = form(input)
    const fields = await new OaFormReader({ request: client.request, operator, budget: client.budget }).fields({ formId: target.formId })
    if (fields.fields.some(field => typeof field.required !== 'boolean')) invalid('OA_DRAFT_FILL_METADATA_INVALID')
    const placeholder = fields.fields.find(field => field.fieldId === travelPlaceholder.fieldId)
    // Older drafts still materialize this empty retired cell although current
    // metadata omits it. If advertised as an active field, its shape must match.
    if (placeholder && Object.entries(travelPlaceholder).some(([name, value]) => placeholder[name] !== value)) invalid('OA_DRAFT_FILL_METADATA_INVALID')
    // Validate the entire fixed template, while allowing required invoice associations
    // to remain absent on this explicitly unsubmitted draft.
    const metadata = hashWriteInput({
      structural: complete.validateExpenseCompleteMetadata({ ...fields, fields: fields.fields.map(field => ({ ...field, required: false })) }),
      required: fields.fields.map(field => [field.fieldId, field.required]).sort()
    })
    if (input.travelerId !== operator.operatorId) invalid('OA_EXPENSE_SELF_REQUIRED')
    const current = await read(client, operator, input, !after)
    if (input.payments?.length) {
      const { verifyPaymentOwner } = await load('compat/oa-expense/payment-split.js')
      await verifyPaymentOwner(client, input.travelerId, input.payments)
    }
    const travelers = current.rows.filter(row => row.fieldId === mapping.traveler.fieldId).flatMap(row => row.dataOptions.map(option => option.optionId))
    if (!travelers.length || travelers.some(id => id !== input.travelerId) ||
      current.rows.some(row => row.fieldId === mapping.invoice.fieldId && row.dataOptions.length)) invalid('OA_DRAFT_FILL_TARGET_CONFLICT')
    if (after) verify(current, patch)
    else {
      if (current.revision !== input.expectedRevision) invalid('OA_DRAFT_FILL_REVISION_CONFLICT')
      const rows = new Map(current.rows.map(row => [key(row), row]))
      for (const row of patch.dataDetails) {
        const old = rows.get(key(row)), definition = Object.values(mapping).find(field => field.fieldId === row.fieldId)
        if (input.rowMode === 'invoiceFacts' && old?.content && old.content !== row.content) invalid('OA_DRAFT_FILL_TARGET_CONFLICT')
        rows.set(key(row), { ...old, ...row, subFormId: definition.subFormId, dataIndex: row.dataIndex ?? null, dataOptions: row.dataOptions ?? [], content: row.content ?? null })
      }
      verify({ rows: [...rows.values()] }, patch)
    }
    return { operator, patch, fingerprint: fingerprint(target, metadata, current, patch),
      data: { revision: current.revision }, async observe() {
        const observed = await read(client, operator, input, true)
        verify(observed, patch)
        return { fingerprint: fingerprint(target, metadata, observed, patch), data: { revision: observed.revision } }
      } }
  }
  const result = (input, execution, readback, dryRun, observation) => ({ targetRequestId: input.targetRequestId, execution, readback, dryRun,
    draftFieldsSaved: readback !== 'not-run', preservedFieldsMatched: readback === 'live' ? true : null,
    revision: observation?.revision ?? null, ...(input.rowMode ? { rowMode: input.rowMode, expenseRowCount: input.rowMode === 'invoiceFacts' ? 0 : input.rowMode === 'perSegment' ? input.segments.length : input.invoices.length } : {}), invoiceCount: input.invoices.length, totalAmount: input.expectedTotal,
    invoiceEntitiesLinked: false, readyToSubmit: false, businessComplete: false })
  return { parse, form, verify, preserved,
    run: (action, raw, context, executionId) => runExpenseDraftPatch({ operation: draftFillOperation.id, errorPrefix: 'OA_DRAFT_FILL',
      protectedTarget: true, parse, digest, result, preflight }, action, raw, context, executionId) }
}
