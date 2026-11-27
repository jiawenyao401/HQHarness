const id = { type: 'string', pattern: '^[1-9][0-9]{0,127}$' }
const text = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S', not: { pattern: '[\\u0000-\\u001f\\u007f]' } }
const money = { type: 'string', pattern: '^(?:0|[1-9][0-9]{0,11})\\.[0-9]{2}$' }
const date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }
const hour = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}$' }
const city = { type: 'object', additionalProperties: false, required: ['optionId', 'content'], properties: { optionId: { type: 'string', pattern: '^[1-9][0-9]*,[1-9][0-9]*,[1-9][0-9]*$' }, content: text } }
const object = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties })
const invoice = object({ number: { type: 'string', pattern: '^[0-9]{20}$' }, date, buyer: text, totalAmount: money, claimedAmount: money,
  description: text, category: { enum: ['transport', 'lodging', 'other'] },
  allocations: { type: 'array', minItems: 1, maxItems: 31, items: object({ date, amount: money }) }
})
invoice.properties.stay = object({ checkIn: date, checkOut: date })

/** An explicitly unsubmitted draft: invoice text is independent of invoice admission. */
export const draftFillOperation = {
  id: 'oa.expense.draft.fill', providers: ['oa'], mcp: { requires: 'oa', write: true },
  command: ['oa', 'expense', 'draft', 'fill'], effects: ['remote-write'],
  description: 'Use rowMode invoiceFacts to save only verified invoice rows when itinerary or allocations are missing; expectedTotal is then the claimed invoice subtotal. Save all source-verified travel/expenses (rowMode perSegment writes one expense row per verified transport segment and one invoice text row per ticket), payment and invoice text rows on an existing editable travel draft, even when invoice admission is pending. Preserves attachments and all invoice entity/buyer fields. Never uploads, links, verifies or submits an invoice. Requires exact current revision and checked amounts; returns independent readback.',
  inputSchema: {
    ...object({
      targetRequestId: id, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$' }, travelerId: id,
      expectedTotal: money, rowMode: { type: 'string', enum: ['perInvoice', 'perSegment', 'invoiceFacts'] },
      segments: { type: 'array', minItems: 1, maxItems: 50, items: {
        ...object({ invoiceNumber: invoice.properties.number, departureDate: date, arrivalDate: date, departureTime: hour,
          arrivalTime: hour, origin: city, destination: city, transport: text, note: text }),
        required: ['invoiceNumber', 'departureDate', 'arrivalDate', 'origin', 'destination', 'transport', 'note']
      } },
      payments: { type: 'array', minItems: 1, maxItems: 20, items: object({ payee: text, bank: text, account: text, amount: money }) },
      days: { type: 'array', minItems: 1, maxItems: 31, items: {
        ...object({
          date, dayFraction: { enum: [0.5, 1] }, departureTime: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}$' },
          arrivalTime: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}$' },
          origin: city, destination: city, transport: text, note: text,
          subsidy: object({ amount: money, policyBasis: text })
        }),
        required: ['date', 'note', 'subsidy']
      } },
      invoices: { type: 'array', minItems: 1, maxItems: 50, items: { ...invoice, required: ['number', 'date', 'buyer', 'totalAmount', 'claimedAmount', 'description'] } }
    }),
    required: ['targetRequestId', 'expectedRevision', 'travelerId', 'expectedTotal', 'invoices'],
    if: { properties: { rowMode: { const: 'invoiceFacts' } }, required: ['rowMode'] },
    then: { properties: { days: false, segments: false, payments: false,
      invoices: { type: 'array', items: object({ number: invoice.properties.number, date, buyer: text,
        totalAmount: money, claimedAmount: money, description: text }) } } },
    else: { properties: { days: {}, invoices: { type: 'array', items: invoice } }, required: ['days'] }
  },
  outputSchema: { type: 'object' }
}
