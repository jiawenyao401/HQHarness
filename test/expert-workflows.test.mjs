import { describe, it, expect, vi } from 'vitest'
import { mkdtemp, writeFile, rm, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../packages/dsh-expert-workflows/index.js'

const variables = ['HQHARNESS_QCC_MCP_URL', 'HQHARNESS_EXPERT_OA_MCP_URL', 'HQHARNESS_EXPERT_MCP_KEY_FILE', 'HQHARNESS_LEGAL_RELAY_ENABLED', 'RAGFLOW_URL', 'RAGFLOW_API_KEY_FILE']
async function isolated(run) {
  const saved = variables.map(key => process.env[key])
  variables.forEach(key => delete process.env[key])
  try { await run() } finally { variables.forEach((key, i) => saved[i] === undefined ? delete process.env[key] : process.env[key] = saved[i]) }
}

describe('DSH expert workflow deployment', () => {
  it('registers exactly the five migrated business roots without replacing reimbursement skills', async () => isolated(async () => {
    const plugin = vi.fn()
    await apply({ plugin })
    expect(plugin).toHaveBeenCalledTimes(1)
    const config = plugin.mock.calls[0][1]
    expect(config.includeDefaultRoots).toBe(false)
    expect((await readdir(config.bundledSkillDir)).sort()).toEqual(['document-drafting', 'investment-contract-review', 'oa-business-travel-application', 'oa-reception-expense', 'project-assessment'])
    for (const slug of await readdir(config.bundledSkillDir)) expect(await readFile(join(config.bundledSkillDir, slug, 'SKILL.md'), 'utf8')).toMatch(/^---\nname: /u)
  }))

  it('passes personal authentication to the stock MCP client for both full directories', async () => isolated(async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-expert-'))
    try {
      const key = join(root, 'key')
      await writeFile(key, 'test-personal-key\n', { mode: 0o600 })
      process.env.HQHARNESS_EXPERT_MCP_KEY_FILE = key
      process.env.HQHARNESS_QCC_MCP_URL = 'http://127.0.0.1:1234/mcp/qcc'
      process.env.HQHARNESS_EXPERT_OA_MCP_URL = 'http://127.0.0.1:1234/mcp/oa'
      const plugin = vi.fn()
      await apply({ plugin })
      expect(plugin).toHaveBeenCalledTimes(3)
      for (const call of plugin.mock.calls.slice(1)) expect(call[1]).toMatchObject({ transport: 'streamable-http', failOnStartupError: true, headers: { Authorization: 'Bearer test-personal-key', 'x-litellm-api-key': 'test-personal-key' } })
      expect(plugin.mock.calls.slice(1).map(call => call[1].serverName)).toEqual(['qcc', 'science-park-oa'])
    } finally { await rm(root, { recursive: true, force: true }) }
  }))

  it('publishes only the opted-in relay endpoint and scoped key path to DSH shell tools', async () => isolated(async () => {
    process.env.RAGFLOW_URL = 'http://legal:3088'
    process.env.RAGFLOW_API_KEY_FILE = '/run/secrets/scoped-client'
    const register = vi.fn()
    const ctx = { plugin: vi.fn(), inject: (_names, cb) => cb({ shellEnv: { register } }) }
    await apply(ctx)
    expect(register).not.toHaveBeenCalled()
    process.env.HQHARNESS_LEGAL_RELAY_ENABLED = '1'
    await apply(ctx)
    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][0].resolve()).toEqual({
      DSH_LEGAL_RELAY_URL: 'http://legal:3088/',
      DSH_LEGAL_RELAY_KEY_FILE: '/run/secrets/scoped-client'
    })
  }))

  it('fails configured MCP startup if its personal credential is missing', async () => isolated(async () => {
    process.env.HQHARNESS_QCC_MCP_URL = 'http://127.0.0.1:1234/mcp/qcc'
    await expect(apply({ plugin: vi.fn() })).rejects.toThrow('requires HQHARNESS_EXPERT_MCP_KEY_FILE')
  }))
})
