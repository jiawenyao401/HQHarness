/** Adapt legacy specialist engines to a call-scoped, live selected target.
 * The connection file and authentication/recovery scope are never rewritten.
 * Existing targets identify their own workflow; new drafts require a unique
 * live candidate or an explicit selection, never a configured default.
 */
export function createRuntimeWorkflowSelection({ CliError, withOaClient, verifyOaOperator, resolveOaWriteRecord, policy, expenseFormId, homeExpenseFormId, travelApplicationFormId }) {
  const exactId = value => typeof value === 'string' && /^[1-9][0-9]{0,127}$/u.test(value)
  const fail = message => { throw new CliError('OA_WORKFLOW_SELECTION_CONFLICT', message, { exitCode: 6 }) }
  return async function operationContext(id, input, context) {
    let operation = id === 'operations.prepare' ? input.operation : id
    if (id === 'operations.apply' || id === 'operations.reconcile') operation = (await resolveOaWriteRecord(input.executionId, context)).operation
    const application = operation === 'oa.workflow.travel.application.draft'
    if (typeof operation !== 'string' || (!application && operation !== 'oa.workflow.submit' && !operation.startsWith('oa.expense.')) ||
        operation === 'oa.expense.materials.check') return context
    const selected = input.workflowId ?? (context.config.env ?? process.env).HQHARNESS_OA_WORKFLOW_ID
    if (selected !== undefined && !exactId(selected)) fail('Provide an exact workflow ID selected for this call.')
    const requestId = input.targetRequestId ?? input.requestId ?? input.expense?.targetRequestId
    const home = operation.startsWith('oa.expense.home.') || input.expenseType === 'home-travel'
    const formId = application ? travelApplicationFormId : home ? homeExpenseFormId : expenseFormId
    const keyword = application ? '' : home ? '居住地' : '差旅'
    const key = application ? 'travelApplication' : home ? 'homeTravelExpense' : 'travelExpense'
    let resolved
    return { ...context, resolveOaProfile: async (profile, pinned) => {
      // Share one selected target through this invocation's nested profile loads;
      // the original write engine still rechecks ownership, fields and revision.
      resolved ??= withOaClient({ ...pinned, resolveOaProfile: undefined }, async client => {
        let workflowId = selected
        if (requestId !== undefined) {
          if (!exactId(requestId)) fail('The existing request ID is invalid.')
          const operator = await verifyOaOperator(client)
          const response = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest',
            query: operator.query({ requestId }) }, { signal: client.budget.signal, preserveNumbers: true })
          const data = response?.data, base = data?.workflowBaseInfo, form = data?.formData
          const forms = [form?.formId, form?.form?.id].filter(value => value != null)
          if (base?.requestId !== requestId || !exactId(base?.workflowId) || !forms.length || forms.some(value => value !== formId) ||
              (workflowId !== undefined && workflowId !== base.workflowId)) fail('The selected workflow and existing expense request disagree.')
          workflowId = base.workflowId
        }
        const travelKind = application ? 'application' : home ? 'home' : 'ordinary'
        const target = await policy.resolveSpecialistBinding(profile, client, { workflowId, formId, keyword, travelKind })
        return { workflowId: target.workflowId, formId: target.formId, bindingVerification: 'creatable-workflow' }
      }, { requireOperator: true })
      const target = await resolved
      return Object.freeze({ ...profile, connection: Object.freeze({ ...profile.connection,
        [key]: target }) })
    } }
  }
}
