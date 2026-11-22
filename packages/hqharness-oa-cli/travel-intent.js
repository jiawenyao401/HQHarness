export function humanMessage(session) {
  return session?.snapshotEvents?.().findLast(event =>
    event.type === 'user/message' && event.data.source?.kind === 'user')?.data
}

export function humanText(session) {
  return humanMessage(session)?.content.filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n') ?? ''
}

export function travelIntent(text) {
  const lines = text.normalize('NFKC').split(/[\n。；;！？]/u).map(line => line.trim())
    .filter(line => line && !/^[>"“‘`]/u.test(line))
  if (lines.some(line => /(?:往返居住地|居住地(?:往返)?).{0,18}报销|报销.{0,18}往返居住地/u.test(line))) {
    return { travel: true, kind: 'home' }
  }
  const travel = lines.some(line => /(?:差旅|出差).{0,18}报销|报销.{0,18}(?:差旅|出差|这趟)|(?:travel|trip) reimbursement/iu.test(line))
  const delegatedTrip = lines.some(line => /(?:出差|差旅).{0,18}(?:票据|发票|车票)/u.test(line)) &&
    lines.some(line => /(?:帮|办理|走|做|申请|代).{0,12}报销/u.test(line))
  return { travel: travel || delegatedTrip, kind: 'ordinary' }
}

export function travelWorkflowKind(name) {
  if (typeof name !== 'string') return null
  const title = name.normalize('NFKC').trim().replace(/^雄安科学园[-_：:\s]*/u, '')
    .replace(/\s*\([^()]*部门\)$/u, '')
    .replace(/\s*\(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\)$/u, '')
  if (/^(?:普通)?差旅(?:费|费用)?报销$/u.test(title)) return 'ordinary'
  if (/^往返居住地(?:费|费用)?报销$/u.test(title)) return 'home'
  if (/^(?:出差|差旅)申请$/u.test(title)) return 'application'
  if (/^业务接待(?:费|费用)?报销$/u.test(title)) return 'reception'
  return null
}
