export const workflowIdSchema = { type: 'string', pattern: '^[1-9][0-9]{0,127}$' }
const id = workflowIdSchema
const optionalText = { type: ['string', 'null'] }
export const workflowPlanOperation = {
  id: 'oa.workflow.plan', providers: ['oa'], mcp: { requires: 'oa' },
  command: ['oa', 'workflow', 'plan'], availability: 'implemented', effects: ['read'],
  description: 'Resolve one workflow available to this OA operator and inspect live fields, labels and automatic draft support without changing configuration or OA data.',
  inputSchema: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['workflowId'], properties: { workflowId: id } },
    { type: 'object', additionalProperties: false, required: ['workflowName'], properties: { workflowName: { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S' } } }
  ] },
  outputSchema: {
    type: 'object', additionalProperties: false,
    required: ['workflowId', 'workflowName', 'formId', 'fields', 'automaticDraftSupported', 'blockers'],
    properties: {
      workflowId: id, workflowName: optionalText, formId: id,
      automaticDraftSupported: { type: 'boolean' }, blockers: { type: 'array', items: { type: 'string' } },
      fields: { type: 'array', maxItems: 1000, items: {
        type: 'object', additionalProperties: false,
        required: ['fieldId', 'dataKey', 'componentKey', 'required', 'deleted', 'subFormId', 'label', 'writable', 'unsupportedReason'],
        properties: {
          fieldId: id, dataKey: optionalText, componentKey: optionalText,
          required: { type: ['boolean', 'null'] }, deleted: { type: ['boolean', 'null'] },
          subFormId: { anyOf: [id, { const: '-1', type: 'string' }, { type: 'null' }] },
          label: optionalText, writable: { type: 'boolean' }, unsupportedReason: optionalText
        }
      } }
    }
  }
}
