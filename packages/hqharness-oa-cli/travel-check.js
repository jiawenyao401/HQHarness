/** Offline arithmetic for a proposed travel ledger; never calls OA or infers source facts. */
export const travelCheckOperation = {
  id: 'travel.check',
  description: 'Offline validation of invoice allocations, exact daily amounts and hotel night dates (perInvoice and perSegment allow gaps between verified dates) before saving. Supply source-verified facts; no OA calls or writes.',
  effects: ['read'],
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['days', 'invoices'],
    properties: {
      rowMode: { type: 'string', enum: ['perInvoice', 'perSegment'] },
      days: { type: 'array', minItems: 1, maxItems: 366, items: {
        type: 'object', additionalProperties: false, required: ['date', 'subsidyAmount', 'subsidyBasis'],
        properties: { date: { type: 'string' }, subsidyAmount: { type: 'string' }, subsidyBasis: { type: 'string' } }
      } },
      invoices: { type: 'array', maxItems: 100, items: {
        type: 'object', additionalProperties: false,
        required: ['number', 'category', 'totalAmount', 'claimedAmount', 'allocations'],
        properties: {
          number: { type: 'string' }, category: { enum: ['transport', 'lodging', 'other'] },
          totalAmount: { type: 'string' }, claimedAmount: { type: 'string' },
          stay: { type: 'object', additionalProperties: false, required: ['checkIn', 'checkOut'],
            properties: { checkIn: { type: 'string' }, checkOut: { type: 'string' } } },
          allocations: { type: 'array', minItems: 1, maxItems: 366, items: {
            type: 'object', additionalProperties: false, required: ['date', 'amount'],
            properties: { date: { type: 'string' }, amount: { type: 'string' } }
          } }
        }
      } },
      expectedInvoiceTotal: { type: 'string' }, expectedReimbursementTotal: { type: 'string' }
    }
  },
  outputSchema: { type: 'object' }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const money = value => typeof value === 'string' && /^(?:0|[1-9][0-9]{0,11})\.[0-9]{2}$/u.test(value)
  ? BigInt(value.replace('.', '')) : null
const format = value => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`
const date = value => {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(value)) return null
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null
}
const dayMs = 86_400_000

/** Invalid or incomplete inputs return issues, never an approval to save. */
export function checkTravel(input) {
  const issues = []
  const fail = (path, code) => issues.push({ path, code })
  if (!object(input) || !Array.isArray(input.days) || !input.days.length || input.days.length > 366 ||
    !Array.isArray(input.invoices) || input.invoices.length > 100) {
    return { valid: false, issues: [{ path: '', code: 'INVALID_LEDGER' }] }
  }
  const rows = new Map()
  for (const [i, day] of input.days.entries()) {
    if (!object(day) || date(day.date) === null || rows.has(day.date) || money(day.subsidyAmount) === null ||
      typeof day.subsidyBasis !== 'string' || !day.subsidyBasis.trim()) {
      fail(`days.${i}`, 'DAY_OR_SUBSIDY_INVALID')
      continue
    }
    rows.set(day.date, { date: day.date, transport: 0n, lodging: 0n, other: 0n,
      subsidy: money(day.subsidyAmount), tickets: new Set() })
  }
  const dates = [...rows.keys()].sort()
  if (!['perInvoice', 'perSegment'].includes(input.rowMode) && dates.some((value, i) => i > 0 && date(value) - date(dates[i - 1]) !== dayMs)) fail('days', 'DAYS_NOT_CONTIGUOUS')
  let invoiceTotal = 0n
  let claimedTotal = 0n
  const numbers = new Set()
  for (const [i, invoice] of input.invoices.entries()) {
    const path = `invoices.${i}`
    if (!object(invoice) || typeof invoice.number !== 'string' || !/^[0-9]{20}$/u.test(invoice.number) ||
      /^0+$/u.test(invoice.number) || numbers.has(invoice.number) ||
      !['transport', 'lodging', 'other'].includes(invoice.category) || money(invoice.totalAmount) === null ||
      money(invoice.claimedAmount) === null || !Array.isArray(invoice.allocations) ||
      !invoice.allocations.length || invoice.allocations.length > 366) {
      fail(path, 'INVOICE_INVALID')
      continue
    }
    numbers.add(invoice.number)
    invoiceTotal += money(invoice.totalAmount)
    claimedTotal += money(invoice.claimedAmount)
    if (money(invoice.claimedAmount) > money(invoice.totalAmount)) fail(path, 'CLAIM_EXCEEDS_FACE_AMOUNT')
    let allocated = 0n
    const allocatedDates = new Set()
    for (const [j, allocation] of invoice.allocations.entries()) {
      if (!object(allocation) || !rows.has(allocation.date) || money(allocation.amount) === null || allocatedDates.has(allocation.date)) {
        fail(`${path}.allocations.${j}`, 'ALLOCATION_INVALID')
        continue
      }
      allocatedDates.add(allocation.date)
      allocated += money(allocation.amount)
      const row = rows.get(allocation.date)
      row[invoice.category] += money(allocation.amount)
      if (invoice.category === 'transport' && money(allocation.amount) > 0n) row.tickets.add(invoice.number)
    }
    if (allocated !== money(invoice.claimedAmount)) fail(path, 'ALLOCATION_SUM_MISMATCH')
    if (invoice.category === 'lodging') {
      const start = object(invoice.stay) ? date(invoice.stay.checkIn) : null
      const end = object(invoice.stay) ? date(invoice.stay.checkOut) : null
      if (start === null || end === null || end <= start || end - start > 366 * dayMs) fail(`${path}.stay`, 'HOTEL_STAY_REQUIRED')
      else {
        const nights = new Set()
        for (let time = start; time < end; time += dayMs) nights.add(new Date(time).toISOString().slice(0, 10))
        if (nights.size !== allocatedDates.size || [...nights].some(value => !allocatedDates.has(value))) fail(`${path}.allocations`, 'HOTEL_NIGHT_DATES_MISMATCH')
      }
    }
  }
  const daily = dates.map(value => {
    const row = rows.get(value)
    const total = row.transport + row.lodging + row.other + row.subsidy
    return { date: value, transport: format(row.transport), lodging: format(row.lodging), other: format(row.other),
      subsidy: format(row.subsidy), total: format(total), transportInvoiceCount: row.tickets.size }
  })
  const reimbursementTotal = claimedTotal + [...rows.values()].reduce((sum, row) => sum + row.subsidy, 0n)
  for (const [key, value] of [['expectedInvoiceTotal', invoiceTotal], ['expectedReimbursementTotal', reimbursementTotal]]) {
    if (input[key] !== undefined && money(input[key]) !== value) fail(key, 'EXPECTED_TOTAL_MISMATCH')
  }
  return { valid: issues.length === 0, issues, invoiceTotal: format(invoiceTotal), claimedTotal: format(claimedTotal),
    reimbursementTotal: format(reimbursementTotal), days: daily }
}
