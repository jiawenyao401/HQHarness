import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const home = process.env.DSH_HOME
if (!home) throw new Error('DSH_HOME is required')
const profile = join(home, 'profiles/web')
await mkdir(profile, { recursive: true })
await mkdir('/workspace', { recursive: true })
const manifest = join(profile, 'package.json')
try { await access(manifest) } catch (error) {
  if (error.code !== 'ENOENT') throw error
  await writeFile(manifest, JSON.stringify({ name: 'hqharness-web-profile', private: true,
    dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } } }) + '\n', { flag: 'wx' })
  await writeFile(join(profile, 'cordis.yml'), '[]\n', { flag: 'wx' })
  await writeFile(join(profile, 'cordis.patch.yml'), '[]\n', { flag: 'wx' })
}
if (process.env.HQHARNESS_MODEL_KEY_FILE) {
  process.env.SCIENCE_PARK_TEST_API_KEY = (await readFile(process.env.HQHARNESS_MODEL_KEY_FILE, 'utf8')).trim()
}
const child = spawn(process.execPath, ['--expose-internals', '/app/build/harness-node-entry.mjs',
  '/app/node_modules/@deepseek-ai/dsh/lib/bin.js', 'web',
  '--patch', '/app/deploy/web/profile.patch.yml', '--no-open'], { cwd: '/workspace', env: process.env, stdio: 'inherit' })
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal))
child.on('error', error => { console.error('Harness launch failed:', error.message); process.exitCode = 1 })
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
