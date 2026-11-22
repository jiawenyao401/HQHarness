// Installed in dist/compat/oa-expense with the pinned CLI.
import { CliError, readUpstreamError } from '../../runtime/errors.js'
import { OaWorkflowReader, readOaCreatableWorkflows } from '../../providers/oa/workflow.js'
import { expenseFormId } from './expense-form.js'
import { expenseCompleteFieldMappings } from './expense-complete-form.js'
import { homeExpenseFormId, homeExpenseFieldMappings } from './home-expense-form.js'

const controls = new Map([[expenseFormId, expenseCompleteFieldMappings.invoice], [homeExpenseFormId, homeExpenseFieldMappings.invoice]])
const invalid = () => { throw new CliError('OA_EXPENSE_INVOICE_LOOKUP_INCOMPLETE', 'Could not establish current OA invoice links.', { exitCode: 6 }) }
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,127}$/u.test(value)

async function formReferences(client, operator, request, formId, wanted) {
  let raw
  try {
    raw = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest',
      query: operator.query({ requestId: request.requestId }) }, { signal: client.budget.signal, preserveNumbers: true })
  } catch (error) {
    const reason = readUpstreamError(error)
    if (reason?.stage === 'workflow-detail' && reason.code === '1200311') return []
    throw error
  }
  const { workflowBaseInfo: base, formData: form } = raw?.data ?? {}
  if (base?.requestId !== request.requestId || base.workflowId !== request.workflowId || base.userId !== operator.operatorId ||
      (form?.formId ?? form?.form?.id) !== formId || !Array.isArray(form.dataDetails)) invalid()
  const found = new Set()
  for (const cell of form.dataDetails) {
    if ((cell.fieldId ?? cell.formField?.id) !== controls.get(formId).fieldId) continue
    const options = cell.dataOptions == null ? [] : Array.isArray(cell.dataOptions) ? cell.dataOptions : [cell.dataOptions]
    for (const option of options) {
      if (!id(option?.optionId)) invalid()
      if (wanted.has(option.optionId)) found.add(option.optionId)
    }
  }
  return [...found]
}

export async function findInvoiceForms(client, operator, ids, except) {
  const wanted = new Set(ids), matches = []
  if (!wanted.size) return matches
  const flows = new Map()
  for (const binding of [client.profile.connection.travelExpense, client.profile.connection.homeTravelExpense]) {
    if (binding && controls.has(binding.formId)) flows.set(binding.workflowId, binding.formId)
  }
  const accessible = await readOaCreatableWorkflows(client, operator, 1)
  if (!Array.isArray(accessible)) invalid()
  for (const flow of accessible) if (id(flow?.id) && controls.has(flow.formId)) flows.set(flow.id, flow.formId)
  if (!flows.size) invalid()
  const reader = new OaWorkflowReader({ request: client.request, budget: client.budget, operator })
  for (const [workflowId, formId] of flows) {
    const seen = new Set()
    for (let page = 1; ; page++) {
      const batch = await reader.requestList('mine', { workflowId, page, pageSize: 100 }, client.profile.connection)
      for (const item of batch.items) {
        if (seen.has(item.requestId)) invalid()
        seen.add(item.requestId)
        if (item.requestId === except) continue
        const refs = await formReferences(client, operator, item, formId, wanted)
        if (refs.length) matches.push({ target: item.requestId, ids: refs })
      }
      if (batch.hasMore === false) break
      if (!batch.items.length) invalid()
    }
  }
  return matches
}

export async function ensureInvoicesAvailable(client, operator, invoices, target) {
  if ((await findInvoiceForms(client, operator, invoices.map(i => i.infoId), target)).length) {
    throw new CliError('OA_EXPENSE_RESOURCE_CONFLICT', 'OA shows the invoice on another expense form.', { exitCode: 6 })
  }
}
