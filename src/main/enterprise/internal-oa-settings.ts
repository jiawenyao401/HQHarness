import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Internal installers initialize their own OA store without importing user history.
 * Existing configuration and credential keys are always retained on upgrades.
 */
export async function prepareInternalOa(resource: string, userData: string): Promise<NodeJS.ProcessEnv> {
  const info = await lstat(resource)
  if (!info.isFile() || info.size > 32_768) throw new Error('Invalid internal OA settings resource')
  const value: unknown = JSON.parse(await readFile(resource, 'utf8'))
  if (!value || typeof value !== 'object' || !('config' in value) || !('credentials' in value)) throw new Error('Invalid internal OA settings')
  const { config, credentials } = value
  if (!config || typeof config !== 'object' || !('schemaVersion' in config) || config.schemaVersion !== 1 ||
      !('connections' in config) || !config.connections || typeof config.connections !== 'object' ||
      !credentials || typeof credentials !== 'object' || !('appKey' in credentials) || !('appSecret' in credentials) ||
      typeof credentials.appKey !== 'string' || typeof credentials.appSecret !== 'string' ||
      !/^[\x21-\x7e]{8,512}$/u.test(credentials.appKey) || !/^[\x21-\x7e]{8,512}$/u.test(credentials.appSecret)) {
    throw new Error('Invalid internal OA settings')
  }
  for (const connection of Object.values(config.connections)) {
    if (!connection || typeof connection !== 'object' || connection.provider !== 'oa') throw new Error('Invalid internal OA connection')
    connection.appKeyRef = 'env:HQHARNESS_INTERNAL_OA_APP_KEY'
    connection.appSecretRef = 'env:HQHARNESS_INTERNAL_OA_APP_SECRET'
  }
  const home = join(userData, 'oa')
  await mkdir(home, { recursive: true, mode: 0o700 })
  async function createOnce(path: string, content: string): Promise<void> {
    try { await writeFile(path, content, { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error }
  }
  await createOnce(join(home, 'config.json'), JSON.stringify(config, null, 2))
  const master = join(home, 'credential-master-key')
  await createOnce(master, randomBytes(32).toString('base64'))
  return {
    HUAQING_CONFIG_HOME: home, HUAQING_STATE_HOME: join(home, 'state'),
    HUAQING_CREDENTIAL_STORE: 'encrypted-file', HUAQING_CREDENTIAL_MASTER_KEY_FILE: master,
    HQHARNESS_INTERNAL_OA_APP_KEY: credentials.appKey, HQHARNESS_INTERNAL_OA_APP_SECRET: credentials.appSecret
  }
}
