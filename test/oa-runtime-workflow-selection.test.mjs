import { expect, it, vi } from 'vitest'
import { createRuntimeWorkflowSelection } from '../packages/hqharness-oa-cli/runtime-workflow-selection.js'

function fixture() {
  class CliError extends Error { constructor(code, message) { super(message); this.code = code } }
  const client = { request: vi.fn(async () => ({ data: { workflowBaseInfo: { requestId: '100', workflowId: '37' }, formData: { formId: '20' } } })), budget: { signal: AbortSignal.timeout(1000) } }
  const policy = { resolveSpecialistBinding: vi.fn(async (_profile, _client, { workflowId, formId }) => ({ workflowId, formId })) }
  const withOaClient = vi.fn((context, run) => { expect(context.resolveOaProfile).toBeUndefined(); return run(client) })
  const resolveOaWriteRecord = vi.fn(async () => ({ operation: 'oa.expense.draft.fill' }))
  const operationContext = createRuntimeWorkflowSelection({ CliError, withOaClient, policy, resolveOaWriteRecord,
    verifyOaOperator: async () => ({ query: value => value }), expenseFormId: '20', travelApplicationFormId: '30' })
  const profile = { connection: { travelExpense: { workflowId: '999', formId: '999' } } }
  const context = selected => ({ profile: 'oa-test', config: { env: selected ? { HQHARNESS_OA_WORKFLOW_ID: selected } : {} } })
  return { operationContext, policy, withOaClient, resolveOaWriteRecord, profile, context, client }
}

it('selects once per call without changing configuration or leaking the choice to the next call', async () => {
  const f = fixture()
  const ctx = await f.operationContext('oa.expense.draft', {}, f.context('37'))
  const one = await ctx.resolveOaProfile(f.profile, ctx)
  expect(one.connection.travelExpense).toMatchObject({ workflowId: '37', formId: '20' })
  await ctx.resolveOaProfile(f.profile, ctx)
  expect(f.withOaClient).toHaveBeenCalledTimes(1)
  const other = await f.operationContext('oa.expense.draft', {}, f.context('38'))
  expect((await other.resolveOaProfile(f.profile, other)).connection.travelExpense.workflowId).toBe('38')
  expect(f.profile.connection.travelExpense.workflowId).toBe('999')
})

it('uses the existing request’s workflow and refuses a conflicting explicit choice', async () => {
  const f = fixture()
  const ctx = await f.operationContext('oa.expense.inspect', { targetRequestId: '100' }, f.context())
  expect((await ctx.resolveOaProfile(f.profile, ctx)).connection.travelExpense.workflowId).toBe('37')
  const wrong = await f.operationContext('oa.expense.inspect', { targetRequestId: '100' }, f.context('38'))
  await expect(wrong.resolveOaProfile(f.profile, wrong)).rejects.toMatchObject({ code: 'OA_WORKFLOW_SELECTION_CONFLICT' })
})

it('routes travel applications through their own field contract and leaves status and discovery local', async () => {
  const f = fixture()
  const base = f.context('37')
  expect(await f.operationContext('operations.status', {}, base)).toBe(base)
  expect(await f.operationContext('oa.workflow.search', {}, base)).toBe(base)
  expect(f.withOaClient).not.toHaveBeenCalled()
  const ctx = await f.operationContext('oa.workflow.travel.application.draft', {}, base)
  expect((await ctx.resolveOaProfile(f.profile, ctx)).connection.travelApplication).toMatchObject({ workflowId: '37', formId: '30' })
  expect(f.policy.resolveSpecialistBinding.mock.lastCall[2]).toMatchObject({ travelKind: 'application' })
  const recovery = await f.operationContext('operations.reconcile', { executionId: 'original', targetRequestId: '100' }, f.context())
  expect(f.resolveOaWriteRecord).toHaveBeenCalledExactlyOnceWith('original', f.context())
  expect((await recovery.resolveOaProfile(f.profile, recovery)).connection.travelExpense.workflowId).toBe('37')
})

it('uses the ordinary contract and resumes existing drafts by ID', async () => {
  const f = fixture()
  const ordinary = await f.operationContext('oa.expense.draft', {}, f.context())
  await ordinary.resolveOaProfile(f.profile, ordinary)
  expect(f.policy.resolveSpecialistBinding.mock.lastCall[2].travelKind).toBe('ordinary')
  const existing = await f.operationContext('oa.expense.inspect', { targetRequestId: '100' }, f.context())
  await existing.resolveOaProfile(f.profile, existing)
  expect(f.policy.resolveSpecialistBinding.mock.lastCall[2]).toMatchObject({ workflowId: '37', travelKind: 'ordinary' })
})

it('accepts only supported reimbursement names before inspecting forms', async () => {
  const { createDynamicWorkflowPolicy } = await import('../packages/hqharness-oa-cli/dynamic-workflow-policy.js')
  const { travelIntent } = await import('../packages/hqharness-oa-cli/travel-intent.js')
  expect(travelIntent('请帮我做差旅报销，材料里写了科研经费')).toEqual({ travel: true, kind: 'ordinary' })
  expect(travelIntent('请填写OA差旅报销申请单，我们没有科研项目差旅报销')).toEqual({ travel: true, kind: 'ordinary' })
  expect(travelIntent('差旅报销，不是科研项目')).toEqual({ travel: true, kind: 'ordinary' })
  expect(travelIntent('帮我办理往返居住地费用报销')).toEqual({ travel: true, kind: 'home' })

  const rows = [
    { id: '17', workflowName: '差旅费报销', formId: '20' },
    { id: '18', workflowName: '科研项目差旅费报销', formId: '20' },
    { id: '19', workflowName: '差旅费汇总报销', formId: '20' }
  ]
  class CliError extends Error { constructor(code, message) { super(message); this.code = code } }
  const client = {
    request: vi.fn(async () => ({ mainFormList: [{ id: '20' }], mainFieldList: [], detailFieldList: [] })),
    budget: { check() {} }
  }
  const selectWorkflow = vi.fn(async (_client, _operator, query) => {
    const row = rows.find(item => item.id === query.workflowId)
    return { ...row, workflowId: row.id }
  })
  const policy = createDynamicWorkflowPolicy({
    CliError, selectWorkflow, verifyOaOperator: async () => ({ query: () => ({}) }),
    readOaCreatableWorkflows: async (_client, _operator, scope) => scope === 1 ? rows : [],
    OaFormReader: class { async fields() { return { fields: [] } } }
  })
  const common = { formId: '20', keyword: '差旅' }
  expect(await policy.resolveSpecialistBinding({}, client, { ...common, travelKind: 'ordinary' })).toMatchObject({ workflowId: '17' })
  await expect(policy.resolveSpecialistBinding({}, client, { ...common, travelKind: 'ordinary', workflowId: '18' }))
    .rejects.toMatchObject({ code: 'OA_SPECIALIST_WORKFLOW_NOT_FOUND' })
  await expect(policy.resolveSpecialistBinding({}, client, { ...common, travelKind: 'ordinary', workflowId: '19' }))
    .rejects.toMatchObject({ code: 'OA_SPECIALIST_WORKFLOW_NOT_FOUND' })
  expect(client.request).toHaveBeenCalledTimes(1)
})
