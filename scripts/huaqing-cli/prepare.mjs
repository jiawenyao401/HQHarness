import { prepareE10Compatibility } from './e10-compat.mjs'
import { prepareInvoiceOriginalCompatibility } from './invoice-original-compat.mjs'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, link, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { x as extractTar } from 'tar'
import { electronExecutable } from '../electron-node-loader.mjs'
import { prepareDraftFillCompatibility } from './draft-fill-compat.mjs'
import { prepareDynamicWorkflowCompatibility } from './dynamic-workflow-compat.mjs'

const execFileAsync = promisify(execFile)
const project = resolve(import.meta.dirname, '../..')
const vendor = join(project, 'packages', 'huaqing-cli-dist')
const lockPath = join(vendor, 'lock.json')
const build = join(project, '.build')
const output = join(build, 'huaqing-cli')
const packageName = '@huaqing/cli'

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function archiveName(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u.test(version)) {
    throw new Error('Huaqing CLI: invalid distribution version')
  }
  return `huaqing-cli-${version}.tgz`
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

async function unpack(bytes, directory) {
  await pipeline(Readable.from([bytes]), extractTar({
    cwd: directory,
    strip: 1,
    strict: true,
    filter(path, entry) {
      const parts = path.replace(/\/$/u, '').split('/')
      if (parts[0] !== 'package' ||
        parts.some(part => !part || part === '.' || part === '..' || /[\\:\0]/u.test(part)) ||
        /^(node_modules|\.npmrc)$/iu.test(parts[1] ?? '') ||
        !['File', 'Directory'].includes(entry.type)) {
        throw new Error(`Huaqing CLI: unexpected npm archive entry ${path}`)
      }
      return true
    }
  }))
  const manifest = await readJson(join(directory, 'package.json'))
  const shrinkwrap = await readJson(join(directory, 'npm-shrinkwrap.json'))
  if (manifest.name !== packageName || manifest.bin?.huaqing !== 'dist/cli.js' ||
    shrinkwrap.name !== packageName || shrinkwrap.version !== manifest.version ||
    shrinkwrap.packages?.['']?.version !== manifest.version) {
    throw new Error('Huaqing CLI: inconsistent package metadata, bin entry or npm shrinkwrap')
  }
  await Promise.all([
    'dist/cli.js',
    'docs/generated/command-catalog.json',
    'examples/node-process.mjs',
    'skills/manifest.json',
    'skills/oa-workflow-travel-expense-reimbursement/SKILL.md'
  ].map(file => access(join(directory, file))))
  return manifest.version
}

async function withStaging(prefix, work) {
  await mkdir(build, { recursive: true })
  const staging = await mkdtemp(join(build, prefix))
  try {
    await work(staging)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function prepare() {
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('Run npm run huaqing-cli:prepare')
  const lock = await readJson(lockPath)
  const bytes = await readFile(join(vendor, archiveName(lock.version)))
  if (hash(bytes) !== lock.sha256) throw new Error('Huaqing CLI: distribution checksum mismatch')

  await withStaging('.huaqing-cli-', async staging => {
    if (await unpack(bytes, staging) !== lock.version) throw new Error('Huaqing CLI: distribution version mismatch')
    // Use the upstream shrinkwrap separately from Desktop's dependency graph.
    // The pinned SQLite and keyring packages ship Node-API bindings in npm.
    try {
      await execFileAsync(process.execPath, [
        npm, 'ci', '--omit=dev', '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links'
      ], { cwd: staging, timeout: 10 * 60_000, windowsHide: true })
    } catch (cause) {
      throw new Error(`Huaqing CLI: locked dependency installation failed\n${cause.stderr ?? cause.message}`, { cause })
    }

    const prebuilds = join(staging, 'node_modules', 'better-sqlite3', 'prebuilds')
    const native = `${process.platform}-${process.arch}.node`
    await access(join(prebuilds, native))
    for (const file of await readdir(prebuilds)) {
      if (file.endsWith('.node') && file !== native) await rm(join(prebuilds, file))
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:HUAQING_.*|NODE_OPTIONS|NODE_PATH)$/iu.test(key)
    ))
    await prepareDraftFillCompatibility(staging)
    await prepareDynamicWorkflowCompatibility(staging)
    await prepareInvoiceOriginalCompatibility(staging)
    await prepareE10Compatibility(staging)
    // Container builds run the same Node-compatible CLI without installing Electron.
    const cliRuntime = process.env.HQHARNESS_CLI_PREPARE_RUNTIME === 'node' ? process.execPath : electronExecutable(project)
    const exportedSkills = join(staging, 'oa-skills')
    await mkdir(exportedSkills)
    for (const skill of ['oa-workflow-travel-expense-reimbursement', 'oa-workflow-commuting-expense-reimbursement']) {
      const closure = join(staging, `export-${skill}`)
      await execFileAsync(cliRuntime, [
        join(staging, 'dist', 'cli.js'), 'skills', 'export', skill,
        '--target-dir', closure, '--format', 'json', '--non-interactive'
      ], { cwd: staging, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000, windowsHide: true })
      const installed = new Set(await readdir(exportedSkills))
      for (const directory of await readdir(closure)) {
        // Both closures are exported from the same validated archive.
        if (!installed.has(directory)) await rename(join(closure, directory), join(exportedSkills, directory))
      }
      await rm(closure, { recursive: true })
    }
    // Installation-owned delivery guidance extends exported Skills without editing vendor input.
    const workflowResult = await readFile(join(project, 'packages/hqharness-oa-cli/workflow-result.md'), 'utf8')
    for (const entry of await readdir(exportedSkills, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^oa-workflow(?:-|$)/u.test(entry.name)) continue
      const skillPath = join(exportedSkills, entry.name, 'SKILL.md')
      await writeFile(skillPath, (await readFile(skillPath, 'utf8')).trimEnd() + '\n' + workflowResult)
    }
    const homeSkill = join(exportedSkills, 'oa-workflow-commuting-expense-reimbursement')
    const homeTop = join(homeSkill, 'SKILL.md')
    const homeEntry = await readFile(homeTop, 'utf8')
    await writeFile(homeTop, homeEntry.replace('# 往返居住地费用报销', `# 往返居住地费用报销

直接选择往返居住地费用报销。核对去返程和固定居住地，缺失或冲突信息集中询问。真实保存/回读失败就如实说明。仅保存草稿，不提交审批。

用户提供发票原件时，每份原件必须走 OA 原件上传。即使汇总单重复列出同一票号，也要上传对应的原始 OFD/PDF；汇总单作为支持材料。每份只尝试一次，最终分别报告收到原件、确认入库和挂到表单的数量及失败原因。保存材料草稿或调用 oa.expense.home.fill 时，宿主按原单执行上传。已有原单也可以调用 oa.expense.invoice.save，传 expenseType=home-travel。使用返回的 infoId 验真并关联同一原单，再补填行程金额。普通差旅的 oa.expense.draft.fill 不适用于此单。

PDF/OFD 发票直接使用 OA 原件识别。按 invoiceUploads.attempted[].facts 中的 number、date、buyer、totalAmount 填发票明细，保留同一张草稿。行程、费用分摊和收款账户使用相应证明。申请单、汇总单等支持材料使用 offline-document-parser；外层压缩包用 extract_and_read。
`))
    const homeReference = join(homeSkill, 'references', 'home-travel.md')
    const homeSteps = await readFile(homeReference, 'utf8')
    await writeFile(homeReference, homeSteps
      .replace('用 \`oa.file.inspect\` 传', '先分拣原票和支持材料：原票采用 OA OCR，支持材料用 huaqing_offline_file；只在缺少原件文件摘要时才用 \`oa.file.inspect\` 传')
      .replace('县名无匹配时保留原文并请用户确认 OA 市级选项。', '县名无匹配时保留原文，最终列为待手填。')
      .replace('扫描 PDF 的原件可读但票面无法提取时，直接用', 'PDF/OFD 发票原件按此费用模板的专用识别入库能力直接用')
      .replace('按实际结果列出已挂、被拒及仍需核实的票。', '同一原件最多一次实际上传/入库尝试；失败不重传、不换入口，不等待执行锁。OFD 若被专用入口拒绝，不伪造 infoId；先保存该模板可独立保存的草稿字段，最终列出票面和待手工关联信息。按实际结果列出已挂、被拒及仍需核实的票。'))
    await writeFile(join(staging, 'desktop-bundle.json'), `${JSON.stringify({
      ...lock, platform: process.platform, arch: process.arch
    }, null, 2)}\n`)
    if ((await readJson(lockPath)).sha256 !== lock.sha256) {
      throw new Error('Huaqing CLI: distribution lock changed during preparation; rebuild with the current lock')
    }
    await rm(output, { recursive: true, force: true })
    await rename(staging, output)
    console.log(`Prepared Huaqing CLI ${lock.version} for ${process.platform}/${process.arch}`)
  })
}

async function update(archive) {
  const bytes = await readFile(resolve(archive))
  const previous = await readJson(lockPath)
  await withStaging('.huaqing-cli-update-', async staging => {
    const version = await unpack(bytes, staging)
    const filename = archiveName(version)
    const sha256 = hash(bytes)
    if (version === previous.version && sha256 !== previous.sha256) {
      throw new Error('Huaqing CLI: a changed distribution requires a new upstream version')
    }
    const candidate = join(staging, filename)
    await writeFile(candidate, bytes)
    const destination = join(vendor, filename)
    // A visible version path always contains the complete, immutable archive.
    try {
      await link(candidate, destination)
    } catch (error) {
      if (error.code !== 'EEXIST' || hash(await readFile(destination)) !== sha256) throw error
    }
    const pendingLock = join(staging, 'lock.json')
    await writeFile(pendingLock, `${JSON.stringify({ source: previous.source, version, sha256 }, null, 2)}\n`)
    await rename(pendingLock, lockPath)
    if (previous.version !== version) await rm(join(vendor, archiveName(previous.version)), { force: true })
    console.log(`Pinned Huaqing CLI ${version} (${sha256})`)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.length === 0) await prepare()
  else if (args.length === 2 && args[0] === '--update') await update(args[1])
  else throw new Error('Use npm run huaqing-cli:prepare or npm run huaqing-cli:update -- <upstream npm tarball>')
}
