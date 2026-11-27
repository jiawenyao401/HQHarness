import { Context } from '@deepseek-ai/cordis'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { apply } from '../packages/hqharness-oa-cli/index.js'

it('mounts the desktop travel skill alongside CLI skills in the real registry', async () => {
  const ctx = new Context()
  const tools = new Map()
  const sections = [], guards = []
  ctx.provide('tools', { register: definition => tools.set(definition.name, definition), guard: policy => guards.push(policy) })
  ctx.provide('systemPrompt', { section: section => sections.push(section) })
  ctx.plugin(SkillRegistry)
  try {
    await new Promise((resolveReady, reject) => {
      ctx.inject(['skills'], async scope => {
        try {
          await apply(scope, { resources: resolve('.build/huaqing-cli') })
          const skills = await scope.skills.list()
          expect(skills).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'oa-travel-reimbursement', invocation: { modelInvocable: true, userInvocable: true } }),
            expect.objectContaining({ name: 'oa-workflow-travel-expense-reimbursement' }),
            expect.objectContaining({ name: 'offline-document-parser', invocation: { modelInvocable: true, userInvocable: true } }),
            expect.objectContaining({ name: 'offline-archive-extractor', invocation: { modelInvocable: true, userInvocable: true } })
          ]))
          const skill = await scope.skills.get('oa-travel-reimbursement')
          const reference = await tools.get('huaqing_oa').execute({
            operation: 'skill.reference', input: { name: skill.name, file: 'SKILL.md' }
          }, {})
          expect(reference.content).toContain(skill.content.trim())
          expect(skill.content.match(/rowMode:"perSegment"/gu)).toHaveLength(2)
          expect(skill.content).toContain('两张表的行数均应等于本单唯一票数')
          expect(skill.content).toContain('用追加式 `oa.expense.invoice.link` 为同一张票再建行')
          const policy = await tools.get('huaqing_oa').execute({
            operation: 'skill.reference', input: { name: skill.name, file: 'references/e10-travel.md' }
          }, {})
          expect(policy.content).toContain('travel.fare.review')
          const fare = input => tools.get('huaqing_oa').execute({ operation: 'travel.fare.review', input }, {})
          const upgraded = { fareClass: '超标席别或舱位', faceAmount: '900.00' }
          expect(await fare(upgraded)).toMatchObject({ claimedAmount: '900.00', needsReview: true })
          expect(await fare({ ...upgraded, orderEligibleAmount: '650.00' })).toMatchObject({ claimedAmount: '650.00', needsReview: false })
          expect(await fare({ ...upgraded, orderEligibleAmount: '999.00' })).toMatchObject({ claimedAmount: null, needsReview: true })
          const home = await scope.skills.get('oa-workflow-commuting-expense-reimbursement')
          expect(home.content).toContain('集中询问')
          expect(home.content).toContain('offline-document-parser')
          const homeRef = await tools.get('huaqing_oa').execute({
            operation: 'skill.reference', input: { name: home.name, file: 'references/home-travel.md' }
          }, {})
          expect(homeRef.content).toContain('同一原件最多一次实际上传/入库尝试')
          expect(homeRef.content).not.toContain('办理中不提问')
          const workflow = await scope.skills.get('oa-workflow')
          expect(workflow.content).toContain('只有以下四类流程')
          expect(workflow.content).toContain('只选择和展示上表中的流程')
          for (const name of ['差旅报销', '往返居住地报销', '差旅申请', '业务接待报销']) {
            expect(workflow.content).toContain(`| ${name}`)
          }
          expect(tools.has('huaqing_offline_file')).toBe(true)
          const user = text => ({ session: { snapshotEvents: () => [{ type: 'user/message',
            data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }] } })
          expect(guards[0]({ name: 'ask_user_question', agent: user('帮我做这次差旅报销') })).toBeUndefined()
          expect(guards[0]({ name: 'request_user_input', agent: user('帮我办理往返居住地报销') })).toBeUndefined()
          expect(guards[0]({ name: 'request_user_input', agent: user('帮我办理采购申请') })).toBeUndefined()
          expect(sections).toHaveLength(6)
          expect(sections).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'huaqing:oa-dynamic-workflow', text: expect.stringContaining('load the installed oa-workflow Skill') }),
            expect.objectContaining({ name: 'huaqing:oa-draft-save' }),
            expect.objectContaining({ name: 'huaqing:oa-visible-attachments' })
          ]))
          resolveReady()
        } catch (error) { reject(error) }
      })
    })
  } finally { await ctx.fiber.dispose() }
})
