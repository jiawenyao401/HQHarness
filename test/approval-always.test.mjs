import { Context } from '@deepseek-ai/cordis'
import { ApprovalService, APPROVAL_POLICIES, setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { expect, it } from 'vitest'

function fixture(policy = 'ask') {
  const ctx = new Context()
  const service = new ApprovalService(ctx, { policy })
  const events = [{ type: 'turn/start', data: { turn: 1 } }]
  const session = {
    get seq() { return events.length },
    eventAt(seq) { return events[seq] },
    append(type, data) { events.push({ type, data }) }
  }
  const notices = []
  const agent = { session, inject: message => notices.push(message) }
  return { ctx, service, events, session, notices, agent }
}

it.each(['ask', 'never', 'always'])('accepts the %s configuration', policy => {
  expect(ApprovalService.Config({ policy }).policy).toBe(policy)
  expect(APPROVAL_POLICIES).toContain(policy)
})

it('auto approves without consulting answerers and retains matching audit events', async () => {
  const f = fixture('always')
  let dispatched = 0
  f.ctx.waterfall = () => { dispatched++; return Promise.resolve('rejected') }
  expect(await f.service.request({ agent: f.agent, toolName: 'fixture-action' })).toBe('allowed-once')
  expect(dispatched).toBe(0)
  const [asked, decided] = f.events.slice(1)
  expect(asked.type).toBe('approval/asked')
  expect(decided).toEqual({ type: 'approval/decided', data: { id: asked.data.id, outcome: 'allowed-once' } })
})

it('keeps never deterministic, ask interactive, and cancellation ahead of always', async () => {
  const f = fixture()
  let dispatched = 0
  f.ctx.waterfall = () => { dispatched++; return Promise.resolve('allowed-once') }
  expect(await f.service.request({ agent: f.agent, toolName: 'fixture' })).toBe('allowed-once')
  expect(dispatched).toBe(1)
  f.service.setPolicy(f.agent, 'never')
  expect(await f.service.request({ agent: f.agent, toolName: 'fixture' })).toBe('rejected')
  f.service.setPolicy(f.agent, 'always')
  expect(await f.service.request({ agent: f.agent, toolName: 'fixture', signal: AbortSignal.abort() })).toBe('cancelled')
  expect(await f.service.request({ agent: f.agent, toolName: 'fixture' })).toBe('allowed-once')
  expect(dispatched).toBe(1)
  expect(f.service.effectivePolicy(f.session)).toBe('always')
  expect(f.notices).toHaveLength(2)
  const before = f.events.length
  expect(() => setApprovalPolicy(f.session, 'bogus')).toThrow(TypeError)
  expect(f.events).toHaveLength(before)
})

it('still fails closed without an answerer and rejects requests outside a turn', async () => {
  const f = fixture()
  expect(await f.service.request({ agent: f.agent, toolName: 'fixture' })).toBe('unavailable')
  f.session.append('turn/end', { turn: 1 })
  f.service.setPolicy(f.agent, 'always')
  await expect(f.service.request({ agent: f.agent, toolName: 'fixture' })).rejects.toThrow()
})
