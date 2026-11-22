import { expect, it, vi } from 'vitest'
import { workflowFormUrl, withWorkflowLink } from '../packages/hqharness-oa-cli/workflow-link.js'

const requestId = '1338789401323945989'
const baseUrl = 'https://oa.example/papi/openapi'
const profile = 'oa-test'
const successful = { issue: null, envelope: { ok: true, meta: { requestId: 'transport-trace-id' },
  data: { requestId, draftSaved: true, readback: 'live', dryRun: false } } }
const settings = (name = profile) => ({ issue: null, envelope: { ok: true,
  data: { name, connections: { oa: { config: { provider: 'oa', baseUrl } } } } } })

it('uses the exact business ID and preserves a mounted OA prefix', () => {
  expect(workflowFormUrl(baseUrl, requestId)).toBe(`https://oa.example/sp/workflow/flowpage/view/${requestId}?requestId=${requestId}`)
  expect(workflowFormUrl('http://oa.internal/tenant/papi/openapi/', requestId)).toBe(`http://oa.internal/tenant/sp/workflow/flowpage/view/${requestId}?requestId=${requestId}`)
})

it.each([['https://oa.example/api', requestId], ['https://key@oa.example/papi/openapi', requestId],
  ['https://oa.example/papi/openapi?token=secret', requestId], ['javascript:alert(1)', requestId],
  [baseUrl, Number(requestId)], [baseUrl, '123\n'], [baseUrl, '123?other=1'], [baseUrl, 'execution-uuid']])(
  'rejects an unsupported URL or non-exact business ID (%s)', (base, id) => {
    expect(workflowFormUrl(base, id)).toBeNull()
  })

it.each(['oa.expense.draft', 'oa.expense.home.draft', 'oa.expense.draft.fill', 'oa.workflow.draft.create', 'oa.workflow.form.fill', 'oa.workflow.submit', 'oa.workflow.detail'])(
  'attaches a clickable form URL to %s without changing the CLI outcome', async operation => {
    const readProfile = vi.fn(async () => settings())
    const result = await withWorkflowLink(successful, { operation, profile, readProfile })
    expect(result.envelope).toBe(successful.envelope)
    expect(result.workflowLink).toMatchObject({ requestId, profile, url: workflowFormUrl(baseUrl, requestId) })
    expect(result.workflowLink.markdown).toBe(`[打开表单](${workflowFormUrl(baseUrl, requestId)})`)
    expect(Object.keys(result)[0]).toBe('workflowLink')
    expect(readProfile).toHaveBeenCalledTimes(1)
    expect(successful).not.toHaveProperty('workflowLink')
  })

it('does not announce a form link for a failed, uncertain, dry-run or unrelated operation', async () => {
  const readProfile = vi.fn(async () => settings())
  for (const [operation, result] of [
    ['oa.expense.draft', { ...successful, issue: { code: 'timeout' } }],
    ['oa.expense.draft', { envelope: { ok: false, data: { requestId } } }],
    ['oa.expense.draft', { envelope: { ok: true, data: { requestId: null } } }],
    ['oa.expense.draft', { envelope: { ok: true, data: { requestId, dryRun: true } } }],
    ['oa.identity.show', successful], ['operations.status', successful]
  ]) expect(await withWorkflowLink(result, { operation, profile, readProfile })).toBe(result)
  expect(readProfile).not.toHaveBeenCalled()
})

it('keeps an authoritative successful save successful when profile lookup fails or returns another environment', async () => {
  for (const readProfile of [async () => { throw new Error('unavailable') }, async () => settings('oa-production')]) {
    const result = await withWorkflowLink(successful, { operation: 'oa.expense.draft', profile, readProfile })
    expect(result.envelope).toBe(successful.envelope)
    expect(result.workflowLink).toEqual({ requestId, profile, url: null, reason: 'OA_FORM_LINK_UNAVAILABLE' })
  }
})


it('links inspect targetRequestId and refuses conflicting business IDs', async () => {
  const options = { operation: 'oa.expense.inspect', profile, readProfile: async () => settings() }
  const inspected = { issue: null, envelope: { ok: true, data: { targetRequestId: requestId, canEdit: true } } }
  const linked = await withWorkflowLink(inspected, options)
  expect(linked.workflowLink.url).toBe(workflowFormUrl(baseUrl, requestId))
  const conflict = { envelope: { ok: true, data: { requestId, targetRequestId: '999' } } }
  expect(await withWorkflowLink(conflict, options)).toBe(conflict)
})
