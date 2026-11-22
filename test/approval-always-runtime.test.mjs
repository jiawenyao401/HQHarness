import { spawn } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { electronExecutable } from '../scripts/electron-node-loader.mjs'
import { resolveTestNodeExecutable } from './node-executable'
import { HarnessRuntime } from '../src/main/runtime/harness-runtime'

const root = resolve(import.meta.dirname, '..')

it('runs autonomous approval through the installed Harness, session invariants and permission projection', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hq-approval-')))
  let runtime
  try {
    const executable = process.platform === 'linux' ? resolveTestNodeExecutable() : electronExecutable(root)
    const probe = join(home, 'probe.mjs')
    await writeFile(probe, `
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
export const name = 'approval-always-probe'
export const inject = ['agentLoop', 'agents', 'approval', 'permissionPresets', 'sessionProjections']
export async function apply(ctx) {
  const saved = ${JSON.stringify(join(home, 'saved-session'))}
  const restored = existsSync(saved)
  const agent = restored
    ? (await ctx.agents.resume({ resumeSessionId: 'approval-always-probe' })).agent
    : await ctx.agentLoop.create('approval-always-probe')
  if (restored) assert.equal(ctx.approval.effectivePolicy(agent.session), 'always')
  const catalog = ctx.permissionPresets.catalog()
  assert(catalog.options.some(option => option.value === 'autonomous'))
  ctx.permissionPresets.apply(agent.session, 'autonomous', policy => ctx.approval.setPolicy(agent, policy))
  assert.equal(ctx.permissionPresets.current(agent.session), 'autonomous')
  assert.equal(ctx.approval.effectivePolicy(agent.session), 'always')
  const turn = restored ? 2 : 1
  agent.session.append('turn/start', { turn })
  const outcome = await ctx.approval.request({ agent, toolName: 'synthetic-no-side-effects' })
  agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
  assert.equal(outcome, 'allowed-once')
  const state = ctx.sessionProjections.stateOf(agent.session, 'permissions')
  assert.equal(state.approval, 'always')
  assert.equal(state.preset, 'autonomous')
  assert.equal(state.sandbox, 'danger-full-access')
  writeFileSync(saved, 'saved')
  console.log('APPROVAL_ALWAYS_PROBE:' + JSON.stringify({ outcome, policy: state.approval, preset: state.preset, restored }))
}
`)
    const source = await readFile(join(root, 'build/dsh-desktop.patch.yml'), 'utf8')
    const patch = join(home, 'probe.patch.yml')
    // Linux development hosts run the Harness service without desktop Office/PPT payloads.
    const platformPatch = process.platform === 'linux'
      ? '\n- id: dsh-desktop-office\n  disabled: true\n- id: dsh-ppt-composer\n  disabled: true\n'
      : ''
    await writeFile(patch, `${source}${platformPatch}\n- insert:\n    - id: approval-always-probe\n      name: ${JSON.stringify(pathToFileURL(probe).href)}\n`)
    runtime = new HarnessRuntime({
      dshEntryPath: join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
      nodeEntryPath: join(root, 'build/harness-node-entry.mjs'),
      nodeExecutablePath: executable,
      dshPatchPath: patch,
      dshSafePatchPath: join(root, 'build/dsh-desktop-safe.patch.yml'),
      dshHome: join(home, 'harness'),
      logPath: join(home, 'harness.log'),
      startupTimeoutMs: 35_000,
      launchProcess: (file, args, options) => spawn(file, args, {
        ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' }
      }),
      onChanged() {}
    })
    await runtime.start(home)
    expect(runtime.snapshot().phase, runtime.snapshot().logs.join('\n')).toBe('ready')
    const marker = 'APPROVAL_ALWAYS_PROBE:'
    let line
    await expect.poll(() => {
      line = runtime.snapshot().logs.find(item => item.includes(marker))
      return Boolean(line)
    }, { timeout: 15_000 }).toBe(true)
    expect(JSON.parse(line.slice(line.indexOf(marker) + marker.length))).toEqual({
      outcome: 'allowed-once', policy: 'always', preset: 'autonomous', restored: false
    })
    await runtime.stop()
    await runtime.start(home)
    expect(runtime.snapshot().phase, runtime.snapshot().logs.join('\n')).toBe('ready')
    await expect.poll(() => runtime.snapshot().logs.some(item =>
      item.includes(marker) && item.includes('\"restored\":true')
    ), { timeout: 15_000 }).toBe(true)
  } finally {
    await runtime?.stop()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 65_000)
