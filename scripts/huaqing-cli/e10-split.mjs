// Generated hunks come from the Linux-compiled huaqing-cli split-payment implementation.
// Validate both sides so installation cannot overwrite a different vendor or desktop adapter.
import { applyPatch } from 'diff'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const digest = text => createHash('sha256').update(text).digest('hex')
async function applyDeltas(root, asset, superseding = []) {
  const deltas = JSON.parse(await readFile(new URL(asset, import.meta.url), 'utf8'))
  for (const file of new Set(deltas.map(p => p.file))) {
    const path = join(root, 'dist/compat/oa-expense', file)
    let original
    try { original = await readFile(path, 'utf8') } catch (error) {
      if (file !== 'payment-split.js' || error.code !== 'ENOENT') throw error
      original = ''
    }
    const variants = deltas.filter(p => p.file === file)
    const before = digest(original)
    if (variants.some(p => p.after === before) || superseding.some(p => p.file === file && p.after === before)) continue
    const delta = variants.find(p => p.before === before)
    if (!delta) throw Error('Unknown split-payment adapter: ' + file)
    const result = applyPatch(original, delta.patch)
    if (typeof result !== 'string' || digest(result) !== delta.after) throw Error('Split-payment patch mismatch: ' + file)
    await writeFile(path, result)
  }
}

const timeGuide = '缺日期取办理当地当天；缺小时以中午 12 时为起点。连续行程将上一段到达作为 previousArrival。同日到达晚于出发、后段晚于前段。优先采用实测或有据距离；铁路缺到达且省别已核实可按同省 2 小时、跨省 4 小时暂估并跨日顺延。逐段备注暂填依据。'
const homeGuide = '先清点全批铁路原票的发到站。无雄安站或白洋淀站时，原票正常上传，按同车次、对应标准席别、同方向的雄安或白洋淀区间截图核价。缺截图按原票面暂填并提醒补截图、修改实报。席别超标的各类原票也照常上传；经济舱、非旅游船三等舱、铁路硬席和二等座按标准核算。核定值写入 claimedAmount 或 ticket.amount；票面总额保留。测试或待补状态写入原草稿备注。'
export async function installTicketRules(root) {
  const policy = JSON.parse(await readFile(new URL('./reimbursement-policy-runtime.json', import.meta.url), 'utf8'))
  const explicit = JSON.parse(await readFile(new URL('./explicit-payees-runtime.json', import.meta.url), 'utf8'))
  await applyDeltas(root, './nkqt-owner-runtime.json', [...policy, ...explicit])
  for (const tree of ['skills','oa-skills']) for (const [name, ref, guide] of [
    ['oa-workflow-commuting-expense-reimbursement','home-travel.md',homeGuide],
    ['oa-workflow-travel-expense-reimbursement','travel.md',timeGuide]
  ]) {
    const references = name.includes('commuting') ? [ref] : [ref,'travel-payment.md']
    for (const path of ['SKILL.md', ...references.map(r => 'references/'+r)]) {
      const file = join(root,tree,name,path)
      let source
      try { source = await readFile(file,'utf8') } catch (error) {
        if (tree === 'oa-skills' && error.code === 'ENOENT') continue
        throw error
      }
      let updated = source.replaceAll('每行户名均须与本单唯一报销人的 OA 实名完全一致', '可填不同户名，按本次确认的真实户名与账号逐行填写')
        .replaceAll('要求按二等座但缺少对应实报数额时，保留待补。','缺对应截图时按票面暂填并提醒修改。')
      if (!path.endsWith('travel-payment.md') && !updated.includes(guide)) updated = updated.trimEnd() + '\n\n' + guide + '\n'
      if (updated !== source) await writeFile(file,updated)
    }
  }
  await writeFile(join(root, 'dist/compat/oa-expense/reimbursement-policy.js'), await readFile(new URL('./reimbursement-policy.js', import.meta.url)))
  await applyDeltas(root, './reimbursement-policy-runtime.json', explicit)
  await applyDeltas(root, './explicit-payees-runtime.json')
  for (const tree of ['skills', 'oa-skills']) {
    for (const [name, guide] of [['oa-workflow-commuting-expense-reimbursement', 'home'], ['oa-workflow-travel-expense-reimbursement', 'travel']]) {
      const top = join(root, tree, name, 'SKILL.md')
      try { await readFile(top) } catch (error) { if (tree === 'oa-skills' && error.code === 'ENOENT') continue; throw error }
      await writeFile(top, await readFile(new URL('./reimbursement-guides/' + guide + '.md', import.meta.url)))
      const ref = join(root, tree, name, 'references', guide === 'home' ? 'home-travel.md' : 'travel.md')
      const text = await readFile(ref, 'utf8')
      await writeFile(ref, text.replaceAll('本人可用自己有权操作的 OA 账号为明确人员代办。', '申请人与报销人均为当前已核验的 OA 操作者。')
        .replaceAll('保存草稿后集中列出仍缺的事实；办理中不提问。', '集中询问仍缺的事实。'))
    }
  }
  const catalogPath = join(root, 'docs/generated/command-catalog.json')
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'))
  const { catalogSnapshot } = await import(pathToFileURL(join(root, 'dist/catalog/operations.js')).href)
  for (const id of ['oa.expense.draft', 'oa.expense.home.draft']) {
    catalog.operations.find(op => op.id === id).inputSchema = catalogSnapshot().operations.find(op => op.id === id).inputSchema
  }
  await writeFile(catalogPath, JSON.stringify(catalog, null, 2) + '\n')
}

export async function installSplitPayments(root) {
  const final = JSON.parse(await readFile(new URL('./nkqt-owner-runtime.json', import.meta.url), 'utf8'))
  const policy = JSON.parse(await readFile(new URL('./reimbursement-policy-runtime.json', import.meta.url), 'utf8'))
  const explicit = JSON.parse(await readFile(new URL('./explicit-payees-runtime.json', import.meta.url), 'utf8'))
  await applyDeltas(root, './e10-split-runtime.json', [...final, ...policy, ...explicit])
  // The desktop exports its own closure on fresh installs. Existing exports are updated in place.
  const guidance = '一张单据保留一名报销人。多个收款账户按本次确认的分摊一次传入 `payments`，每行包含 `payee`、`bank`、`account`、`amount`。账号保留为字符串，金额用两位小数，逐行大于零，总和等于本单已核实的报销合计。可填不同户名，按本次确认的真实户名与账号逐行填写，同一账号仅列一次；单次最多 20 行。已有付款行一并列入本次完整分摊。沿同一单号和最新修订保存并回读，通过后只报告行数、合计与状态。'
  for (const [name, operation, reference] of [
    ['oa-workflow-travel-expense-reimbursement','oa.expense.payment.fill','travel-payment.md'],
    ['oa-workflow-commuting-expense-reimbursement','oa.expense.home.fill','home-travel.md']
  ]) {
    for (const tree of ['skills', 'oa-skills']) for (const file of ['SKILL.md', 'references/' + reference]) {
      const skill = join(root, tree, name, file)
      let contents
      try { contents = await readFile(skill, 'utf8') } catch (error) {
        if (tree === 'oa-skills' && error.code === 'ENOENT') continue
        throw error
      }
      const normalized = contents.replaceAll('每行户名均须与本单唯一报销人的 OA 实名完全一致', '可填不同户名，按本次确认的真实户名与账号逐行填写')
      if (!normalized.includes(guidance)) await writeFile(skill, normalized.trimEnd() + '\n\n' + operation + '。' + guidance + '\n')
      else if (normalized !== contents) await writeFile(skill, normalized)
    }
  }
  await installTicketRules(root)
  const path = join(root, 'docs/generated/command-catalog.json')
  const catalog = JSON.parse(await readFile(path, 'utf8'))
  const { catalogSnapshot } = await import(pathToFileURL(join(root, 'dist/catalog/operations.js')).href)
  const operations = catalogSnapshot().operations
  for (const id of ['oa.expense.payment.fill', 'oa.expense.home.fill']) {
    const actual = operations.find(op => op.id === id)
    const entry = catalog.operations.find(op => op.id === id)
    if (!actual?.inputSchema.properties.payments || !entry) throw Error('Missing split-payment operation: ' + id)
    entry.inputSchema = actual.inputSchema
  }
  await writeFile(path, JSON.stringify(catalog, null, 2) + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await (process.argv[3] === '--ticket-rules' ? installTicketRules : installSplitPayments)(process.argv[2])
