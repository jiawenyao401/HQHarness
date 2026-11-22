import { expect, it, vi } from 'vitest'
import { createTravelInvoiceFinish } from '../packages/hqharness-oa-cli/travel-invoice-finish.js'

const targetRequestId = '1340347641128075269'
const invoice = { number: '26139520372000031248', date: '2026-09-19', totalAmount: '54.00' }
const pendingInvoices = [{ number: invoice.number, date: invoice.date, amount: '54.00' }]
const workflowLink = { markdown: '[打开表单](http://test.invalid/form)' }
const draft = { envelope: { ok: true, data: { draftFieldsSaved: true, readback: 'live', targetRequestId } }, workflowLink }
const conflict = { envelope: { ok: false, error: { code: 'OA_EXPENSE_RESOURCE_CONFLICT' } } }
const fields = { targetRequestId, rowMode: 'perInvoice', invoices: [invoice] }

it('hands off the saved draft and blocks new invoice calls before dispatch in the same turn', async () => {
  const flow = createTravelInvoiceFinish(), session = {}, readOnce = vi.fn()
  const scope = { session, turn: 'first', profile: 'test' }
  expect(await flow.observe({ ...scope, operation: 'oa.expense.draft.fill', input: fields, result: draft, readOnce }))
    .toMatchObject({ workflowLink, pendingInvoices, finalResponseRequired: true })
  for (const operation of ['oa.expense.invoice.link', 'oa.expense.invoice.verify', 'oa.invoice.upload', 'oa.expense.complete', 'oa.invoice.query']) {
    expect(flow.block(session, 'first', 'test', operation, fields)).toMatchObject({
      error: { code: 'HUAQING_OA_INVOICE_APPEND_BLOCKED', retryable: false }, workflowLink, pendingInvoices
    })
  }
  expect(flow.blocksShell(session, 'first')).toBe(true)
  expect(flow.block(session, 'first', 'test', 'oa.expense.payment.fill', fields)).toBeUndefined()
  expect(flow.block(session, 'first', 'test', 'oa.expense.invoice.link', { ...fields, expenseType: 'home-travel' })).toBeUndefined()
  expect(readOnce).not.toHaveBeenCalled()
  expect(flow.blocksShell(session, 'next')).toBe(false)
})

it('checks the same draft once even when the read fails, then refuses retries without delaying the draft save', async () => {
  const flow = createTravelInvoiceFinish(), session = {}, readOnce = vi.fn().mockRejectedValue(new Error('offline'))
  const scope = { session, turn: 'first', profile: 'test' }
  const event = { ...scope, operation: 'oa.expense.invoice.save', input: fields, result: conflict, readOnce }
  const started = performance.now()
  await Promise.all([flow.observe(event), flow.observe(event)])
  expect(readOnce).toHaveBeenCalledExactlyOnceWith('oa.expense.inspect', { targetRequestId })
  expect(flow.blocksShell(session, 'first')).toBe(true)
  for (const op of ['operations.status', 'operations.apply', 'operations.reconcile', 'oa.expense.invoice.save', 'oa.invoice.query']) {
    expect(flow.block(session, 'first', 'test', op, fields)?.error.code).toBe('HUAQING_OA_INVOICE_CONFLICT_STOP')
  }
  expect(flow.block(session, 'first', 'test', 'oa.expense.draft.fill', fields)).toBeUndefined()
  const saved = await flow.observe({ ...event, operation: 'oa.expense.draft.fill', result: draft })
  expect(saved).toMatchObject({ workflowLink, pendingInvoices, finalResponseRequired: true,
    conflictCheck: { operation: 'oa.expense.inspect', state: 'not-confirmed' } })
  expect(readOnce).toHaveBeenCalledTimes(1)
  expect(performance.now() - started).toBeLessThan(1000)
})

it('attempts each distinct verified original once when successful, and does not treat upload receipts as associations', async () => {
  const flow = createTravelInvoiceFinish(), session = {}
  const upload = vi.fn().mockResolvedValue({ envelope: { ok: true, data: { fileId: 'receipt', readback: 'acknowledged' } } })
  const originals = [invoice, { ...invoice, number: '26139520372000031249' }].map((ticket, i) => ({ number: ticket.number, sha256: String(i + 1).repeat(64) }))
  const input = { ...fields, invoices: originals.map(item => ({ ...invoice, number: item.number })) }
  const first = await flow.uploadBeforeSave(session, 'first', 'test', input, originals, upload)
  expect(first).toEqual({ status: 'receipts-returned', attempted: originals.map(item => ({ number: item.number, status: 'receipt-returned', fileId: 'receipt' })), notAttempted: [] })
  expect(await flow.uploadBeforeSave(session, 'first', 'test', input, originals, upload)).toEqual(first)
  expect(upload).toHaveBeenCalledTimes(2)
  const saved = await flow.observe({ session, turn: 'first', profile: 'test', operation: 'oa.expense.draft.fill', input, result: draft })
  expect(saved.pendingInvoices.map(item => item.number)).toEqual(originals.map(item => item.number))
})

it('preserves the upload receipt from a successful tracked admission in lossless tool JSON', async () => {
  const flow = createTravelInvoiceFinish()
  const r = await flow.uploadBeforeSave({}, 'turn', 'profile', fields, [{ ...invoice, sha256: 'a'.repeat(64) }], () => ({
    envelope: { ok: true, data: { invoiceSaved: true, infoId: '123', readback: 'live', execution: { executionId: 'run',
      steps: [{ stepId: 'invoice-original-upload', status: 'succeeded', objectId: '456' }] } } }
  }))
  expect(r).toStrictEqual(JSON.parse(JSON.stringify(r)))
  expect(r.attempted[0]).toMatchObject({ status: 'entity-confirmed', fileId: '456', executionId: 'run', infoId: '123' })
})
