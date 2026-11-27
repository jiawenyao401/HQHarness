import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as filesystem from '@deepseek-ai/dsh-skill-filesystem'
import * as mcp from '@deepseek-ai/dsh-mcp-client'

export const name = 'dsh-expert-workflows'
export const inject = ['skills']

// Connections are deployment-owned. Never ask the model to obtain platform keys.
export async function apply(ctx, config = {}) {
  await ctx.plugin(filesystem, {
    providerName: 'dsh-expert-workflows',
    includeDefaultRoots: false,
    bundledSkillDir: fileURLToPath(new URL('./skills/', import.meta.url)),
    watch: false,
    watchFollowSymlinks: false
  })
  if (process.env.HQHARNESS_LEGAL_RELAY_ENABLED === '1') {
    const endpoint = new URL(process.env.RAGFLOW_URL)
    const keyFile = process.env.RAGFLOW_API_KEY_FILE
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash || !keyFile || !isAbsolute(keyFile)) {
      throw new Error(`${name}: legal relay requires a service URL and an absolute client credential path`)
    }
    // Shell tools drop ambient deployment variables. Register only the relay location
    // and scoped client file reference. The upstream knowledge key stays in the relay.
    ctx.inject(['shellEnv'], shell => {
      shell.shellEnv.register({
        name: 'dsh-contract-legal-relay',
        variables: {
          DSH_LEGAL_RELAY_URL: { description: 'Deployment-managed contract law retrieval endpoint.' },
          DSH_LEGAL_RELAY_KEY_FILE: { description: 'File reference for the scoped contract law retrieval client.' }
        },
        resolve: () => ({ DSH_LEGAL_RELAY_URL: endpoint.href, DSH_LEGAL_RELAY_KEY_FILE: keyFile })
      })
    })
  }
  for (const [serverName, variable] of [['qcc', 'HQHARNESS_QCC_MCP_URL'], ['science-park-oa', 'HQHARNESS_EXPERT_OA_MCP_URL']]) {
    const endpoint = process.env[variable]
    if (!endpoint) continue
    const keyFile = process.env.HQHARNESS_EXPERT_MCP_KEY_FILE
    if (!keyFile) throw new Error(`${name}: ${variable} requires HQHARNESS_EXPERT_MCP_KEY_FILE`)
    const key = (await readFile(keyFile, 'utf8')).trim()
    if (!key || /[\r\n]/u.test(key)) throw new Error(`${name}: invalid personal MCP credential file`)
    await ctx.plugin(mcp, {
      serverName,
      transport: 'streamable-http',
      url: new URL(endpoint).href,
      headers: { Authorization: `Bearer ${key}`, 'x-litellm-api-key': key },
      toolCallTimeoutMs: 60_000,
      failOnStartupError: config.requireMcpAtStartup !== false
    })
  }
}
