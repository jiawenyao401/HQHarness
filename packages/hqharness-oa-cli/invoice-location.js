const number = { type: 'string', pattern: '^[0-9]{20}$' }
const numbers = { type: 'array', uniqueItems: true, maxItems: 100, items: number }
export const invoiceLocation = {
  id: 'oa.expense.invoice.locate', providers: ['oa'], mcp: { requires: 'oa' },
  command: ['oa', 'expense', 'invoice', 'locate'], availability: 'implemented', effects: ['read'],
  description: 'Read the OA invoice pool and current expense forms for exact invoice numbers.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['numbers'], properties: { numbers: { ...numbers, minItems: 1 } } },
  outputSchema: { type: 'object', additionalProperties: false, required: ['status', 'linkedNumbers', 'pendingNumbers'],
    properties: { status: { enum: ['no-claim', 'confirmed', 'conflict'] }, linkedNumbers: numbers, pendingNumbers: numbers,
      poolNumbers: numbers, targetRequestId: { type: 'string', pattern: '^[1-9][0-9]{0,127}$' } } }
}


export function createInvoiceLocation(load) {
  return async ({ numbers }, context) => {
    const { withOaClient } = await load('compat/oa-expense/session.js')
    const { createInvoiceReader } = await load('compat/oa-expense/expense-invoice.js')
    const { findInvoiceForms } = await load('compat/oa-expense/live-invoice-forms.js')
    const { verifyOaOperator } = await load('providers/oa/identity.js')
    const { CliError } = await load('runtime/errors.js')
    return withOaClient(context, async client => {
      const operator = await verifyOaOperator(client)
      const reader = createInvoiceReader(client, operator)
      const pool = new Map()
      for (const number of numbers) {
        const result = await reader.query({ number })
        if (!result.coverage.complete || result.items.length > 1)
          throw new CliError('OA_EXPENSE_INVOICE_LOOKUP_INCOMPLETE', 'OA did not return a unique invoice lookup.', { exitCode: 6 })
        if (result.items.length) pool.set(result.items[0].id, number)
      }
      const forms = await findInvoiceForms(client, operator, pool.keys())
      const linked = new Set(forms.flatMap(f => f.ids.map(id => pool.get(id))))
      const pendingNumbers = numbers.filter(n => !linked.has(n))
      return { status: !forms.length ? 'no-claim' : forms.length === 1 && !pendingNumbers.length ? 'confirmed' : 'conflict',
        ...(forms.length === 1 ? { targetRequestId: forms[0].target } : {}), poolNumbers: [...pool.values()],
        linkedNumbers: numbers.filter(n => linked.has(n)), pendingNumbers }
    }, { requireOperator: true })
  }
}
