import { travelWorkflowKind } from './travel-intent.js'

const exactId = value => typeof value === 'string' && /^[1-9][0-9]{0,127}$/u.test(value)
const supported = new Set(['Text', 'DateComponent'])

/** Installation-owned policy; dependencies come from the pinned CLI adapter.
 * No discovered binding is persisted to connection configuration. The tracked
 * write engine re-resolves it before dispatch and fingerprints the live schema.
 */
export function createDynamicWorkflowPolicy({ CliError, selectWorkflow, verifyOaOperator, OaFormReader, withOaClient, readOaCreatableWorkflows }) {
  const fail = (code, message) => { throw new CliError(code, message, { exitCode: 6 }) }
  async function inspect(client, selector, expectedFormId, travelKind) {
    const operator = await verifyOaOperator(client)
    const selected = await selectWorkflow(client, operator, selector)
    if (travelKind && travelWorkflowKind(selected.workflowName) !== travelKind) return null
    const reply = await client.request({ method: 'POST', path: '/api/workflow/pathdef/openapi/getFormInfo',
      json: { ...operator.query(), workflowId: selected.workflowId,
        needMainFormInfo: true, needDetailFormInfo: true, needMainFieldInfo: true, needDetailFieldInfo: true }
    }, { signal: client.budget.signal, preserveNumbers: ['id', 'mainFormId', 'formId', 'detailTableId'] })
    if (!Array.isArray(reply?.mainFormList) || reply.mainFormList.length !== 1 ||
        !exactId(reply.mainFormList[0]?.id) ||
        (reply.mainFormList[0].module != null && reply.mainFormList[0].module !== 'workflow')) {
      fail('OA_WORKFLOW_DYNAMIC_FORM_INVALID', 'OA must identify one live main form for the selected workflow.')
    }
    const formId = reply.mainFormList[0].id
    if (selected.formId !== null && selected.formId !== formId) {
      fail('OA_WORKFLOW_RESOLVE_FORM_CONFLICT', 'The creatable workflow and live form metadata disagree.')
    }
    if (expectedFormId !== undefined && formId !== expectedFormId) return null
    if (![reply.mainFieldList, reply.detailFieldList].every(rows => Array.isArray(rows) && rows.length <= 1000)) {
      fail('OA_WORKFLOW_DYNAMIC_FIELDS_INVALID', 'OA did not return bounded main and detail field definitions.')
    }
    const labels = new Map()
    for (const row of [...reply.mainFieldList, ...reply.detailFieldList]) {
      if (!exactId(row?.id) || row.formId !== formId || labels.has(row.id)) {
        fail('OA_WORKFLOW_DYNAMIC_FIELDS_INVALID', 'OA returned conflicting field identities.')
      }
      const label = row.fieldLabel ?? row.name ?? null
      if (label !== null && (typeof label !== 'string' || label.length > 1024)) {
        fail('OA_WORKFLOW_DYNAMIC_FIELDS_INVALID', 'OA returned an invalid field label.')
      }
      labels.set(row.id, { label, required: row.required, deleted: row.delete,
        detail: row.detail === true || row.detailTableId != null && row.detailTableId !== '-1' })
    }
    const metadata = await new OaFormReader({ request: client.request, operator, budget: client.budget }).fields({ formId })
    // getFormInfo includes deleted historical definitions; getFieldById omits
    // them. Only an explicitly deleted extra definition may be ignored.
    const liveIds = new Set(metadata.fields.map(field => field.fieldId))
    if ([...labels].some(([id, definition]) => !liveIds.has(id) && definition.deleted !== true)) {
      fail('OA_WORKFLOW_DYNAMIC_FIELDS_INVALID', 'An active workflow field is missing from the live form schema.')
    }
    const fields = metadata.fields.map(field => {
      const definition = labels.get(field.fieldId)
      let unsupportedReason = null
      if (!definition || definition.detail !== (field.subFormId !== '-1' && field.subFormId !== null) ||
          typeof definition.required === 'boolean' && definition.required !== field.required ||
          typeof definition.deleted === 'boolean' && definition.deleted !== field.deleted) unsupportedReason = 'metadata-conflict'
      else if (field.deleted !== false || field.required === null || field.subFormId === null) unsupportedReason = 'unverified-metadata'
      else if (field.subFormId !== '-1') unsupportedReason = 'detail-table'
      else if (!supported.has(field.componentKey)) unsupportedReason = 'unsupported-control'
      return { ...field, label: definition?.label ?? null, writable: unsupportedReason === null, unsupportedReason }
    })
    const blockers = fields.filter(field => field.deleted !== true &&
      (field.unsupportedReason === 'metadata-conflict' || field.deleted === null || field.required === null ||
        field.required === true && !field.writable)).map(field => `${field.fieldId}:${field.unsupportedReason}`)
    if (!fields.some(field => field.writable)) blockers.push('no-supported-fields')
    if (fields.filter(field => field.required === true && field.deleted === false).length > 32) blockers.push('too-many-required-fields')
    client.budget.check()
    return { workflowId: selected.workflowId, workflowName: selected.workflowName, formId, fields,
      automaticDraftSupported: blockers.length === 0, blockers }
  }
  async function resolveBinding(profile, workflowId, contextOrClient) {
    const plan = typeof contextOrClient.request === 'function'
      ? await inspect(contextOrClient, { workflowId })
      : await withOaClient(contextOrClient, client => inspect(client, { workflowId }), { requireOperator: true })
    if (plan.fields.some(field => field.unsupportedReason === 'metadata-conflict')) {
      fail('OA_WORKFLOW_DYNAMIC_FIELDS_INVALID', 'Live form definitions disagree. Refresh the workflow plan before writing.')
    }
    return { workflowId, formId: plan.formId, verification: 'live-creatable',
      fields: plan.fields.filter(field => field.writable).map(({ fieldId, componentKey }) => ({ fieldId, componentKey })).sort((a, b) => a.fieldId.localeCompare(b.fieldId)) }
  }
  /** Resolve a specialist by current initiation access and its verified form
   * contract. Historical requests never select a workflow or supply user facts.
   */
  async function resolveSpecialistBinding(profile, contextOrClient, { workflowId, formId, keyword, travelKind }) {
    const resolve = async client => {
      const candidates = new Set()
      if (workflowId !== undefined) candidates.add(workflowId)
      else {
        const operator = await verifyOaOperator(client)
        for (const scope of [0, 1]) {
          const rows = await readOaCreatableWorkflows(client, operator, scope)
          if (!Array.isArray(rows)) fail('OA_WORKFLOW_RESOLVE_RESPONSE_INVALID', 'OA returned an invalid creatable workflow list.')
          for (const row of rows) {
            if (typeof row?.workflowName !== 'string' || !row.workflowName.includes(keyword) ||
                (travelKind && travelWorkflowKind(row.workflowName) !== travelKind) ||
                row.curAccountCreateAble !== undefined && row.curAccountCreateAble !== true) continue
            if (!exactId(row.id)) fail('OA_WORKFLOW_RESOLVE_RESPONSE_INVALID', 'OA returned an invalid workflow identifier.')
            if (travelKind && row.formId != null && row.formId !== formId) continue
            candidates.add(row.id)
          }
        }
      }
      // Unrelated specialist operations retain their pre-inspection ambiguity check.
      if (candidates.size > 1 && !travelKind) fail('OA_SPECIALIST_WORKFLOW_AMBIGUOUS', 'Multiple workflows match the requested type.')
      const matches = []
      for (const id of candidates) {
        const plan = await inspect(client, { workflowId: id }, formId, travelKind)
        if (!plan) continue
        if (plan.fields.some(field => field.unsupportedReason === 'metadata-conflict')) {
          fail('OA_WORKFLOW_DYNAMIC_FIELDS_INVALID', 'Live specialist form definitions disagree.')
        }
        matches.push({ workflowId: plan.workflowId, formId, verification: 'live-creatable' })
      }
      if (matches.length !== 1) fail(matches.length ? 'OA_SPECIALIST_WORKFLOW_AMBIGUOUS' : 'OA_SPECIALIST_WORKFLOW_NOT_FOUND',
        'No unique supported travel form was verified. Report the workflow restriction with the final result.')
      return matches[0]
    }
    return typeof contextOrClient.request === 'function' ? resolve(contextOrClient)
      : withOaClient(contextOrClient, resolve, { requireOperator: true })
  }
  return { inspect, resolveBinding, resolveSpecialistBinding, plan: (input, context) => withOaClient(context, client => inspect(client, input), { requireOperator: true }) }
}
