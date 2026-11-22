import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareInternalOa } from '../src/main/enterprise/internal-oa-settings'

it('initializes a portable isolated OA store and retains existing settings and keys on upgrade', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hqharness-internal-oa-'))
  try {
    const resource = join(home, 'settings.json')
    await writeFile(resource, JSON.stringify({ config: { schemaVersion: 1, defaultProfile: 'fixture', profiles: { fixture: { connections: { oa: 'fixture' } } }, connections: { fixture: { provider: 'oa', baseUrl: 'https://oa.example/papi/openapi' } } }, credentials: { appKey: 'fixture-app-key', appSecret: 'fixture-app-secret' } }))
    const environment = await prepareInternalOa(resource, home)
    const config = join(environment.HUAQING_CONFIG_HOME!, 'config.json')
    expect(JSON.parse(await readFile(config, 'utf8')).connections.fixture.appKeyRef).toBe('env:HQHARNESS_INTERNAL_OA_APP_KEY')
    expect(environment.HQHARNESS_INTERNAL_OA_APP_SECRET).toBe('fixture-app-secret')
    const key = await readFile(environment.HUAQING_CREDENTIAL_MASTER_KEY_FILE!, 'utf8')
    expect(Buffer.from(key, 'base64')).toHaveLength(32)
    await writeFile(config, '{"existing":true}')
    await prepareInternalOa(resource, home)
    expect(await readFile(config, 'utf8')).toBe('{"existing":true}')
    expect(await readFile(environment.HUAQING_CREDENTIAL_MASTER_KEY_FILE!, 'utf8')).toBe(key)
    await writeFile(resource, '{"config":{},"credentials":{"appKey":"secret"}}')
    await expect(prepareInternalOa(resource, home)).rejects.toThrow('Invalid internal OA settings')
  } finally { await rm(home, { recursive: true, force: true }) }
})
