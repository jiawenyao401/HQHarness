import { expect, it } from 'vitest'
import { checkTravel } from '../packages/hqharness-oa-cli/travel-check.js'

function ledger() {
  return {
    days: ['2026-11-02', '2026-11-03'].map(date => ({ date, subsidyAmount: '180.00', subsidyBasis: 'Confirmed for this synthetic case' })),
    invoices: [
      { number: '12345678901234567891', category: 'transport', totalAmount: '1000.00', claimedAmount: '1000.00', allocations: [{ date: '2026-11-02', amount: '1000.00' }] },
      { number: '12345678901234567892', category: 'transport', totalAmount: '1000.00', claimedAmount: '1000.00', allocations: [{ date: '2026-11-03', amount: '1000.00' }] },
      { number: '12345678901234567893', category: 'lodging', totalAmount: '500.00', claimedAmount: '500.00', stay: { checkIn: '2026-11-02', checkOut: '2026-11-03' }, allocations: [{ date: '2026-11-02', amount: '500.00' }] }
    ],
    expectedInvoiceTotal: '2500.00', expectedReimbursementTotal: '2860.00'
  }
}

it('computes exact totals, separates subsidies and counts only transport invoices', () => {
  expect(checkTravel(ledger())).toMatchObject({ valid: true, invoiceTotal: '2500.00', reimbursementTotal: '2860.00', days: [
    { date: '2026-11-02', lodging: '500.00', total: '1680.00', transportInvoiceCount: 1 },
    { date: '2026-11-03', lodging: '0.00', total: '1180.00', transportInvoiceCount: 1 }
  ] })
})

it('rejects the observed model error of splitting one hotel night over two dates and claiming the wrong face total', () => {
  const input = ledger()
  input.invoices[2].allocations = input.days.map(day => ({ date: day.date, amount: '250.00' }))
  input.expectedInvoiceTotal = '3000.00'
  expect(checkTravel(input)).toMatchObject({ valid: false, issues: expect.arrayContaining([
    { path: 'invoices.2.allocations', code: 'HOTEL_NIGHT_DATES_MISMATCH' },
    { path: 'expectedInvoiceTotal', code: 'EXPECTED_TOTAL_MISMATCH' }
  ]) })
})

it('rejects missing subsidy evidence, duplicate invoices and overclaims', () => {
  const input = ledger()
  input.days[0].subsidyBasis = ''
  input.invoices[1].number = input.invoices[0].number
  input.invoices[2].claimedAmount = '501.00'
  expect(checkTravel(input)).toMatchObject({ valid: false, issues: expect.arrayContaining([
    { path: 'days.0', code: 'DAY_OR_SUBSIDY_INVALID' },
    { path: 'invoices.1', code: 'INVOICE_INVALID' },
    { path: 'invoices.2', code: 'CLAIM_EXCEEDS_FACE_AMOUNT' }
  ]) })
})

it('rejects malformed dates, non-decimal amounts and allocations outside the trip', () => {
  const input = ledger()
  input.days[1].date = '2026-02-30'
  input.invoices[0].totalAmount = '1e3'
  expect(checkTravel(input).valid).toBe(false)
  input.invoices[0].totalAmount = '1000.00'
  input.invoices[0].allocations[0].date = '2026-11-05'
  expect(checkTravel(input).issues).toContainEqual({ path: 'invoices.0.allocations.0', code: 'ALLOCATION_INVALID' })
})

it('supports explicit partial claims without substituting face totals for the payable amount', () => {
  const input = ledger()
  input.invoices[0].claimedAmount = '900.00'
  input.invoices[0].allocations[0].amount = '900.00'
  input.expectedReimbursementTotal = '2760.00'
  expect(checkTravel(input)).toMatchObject({ valid: true, invoiceTotal: '2500.00', claimedTotal: '2400.00', reimbursementTotal: '2760.00' })
})

it('handles invalid roots without executing anything', () => {
  for (const input of [null, {}, { days: [], invoices: [] }, { days: [null], invoices: [null] }]) expect(checkTravel(input).valid).toBe(false)
})
