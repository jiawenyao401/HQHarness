import { reviewTravelFare } from './travel-policy.js'

const text = { type: 'string', minLength: 1, maxLength: 160 }
const route = { departure: text, destination: text }
const railClasses = ['硬座','硬卧','动车或高铁二等座','全列软席列车二等软座']
const endpoint = s => typeof s === 'string' ? s.trim().replace(/站$/u, '') : ''
const local = s => ['雄安','白洋淀'].includes(endpoint(s))
const ticket = { type: 'object', additionalProperties: false, properties: { ...route, train: text, travelDate: text } }
const amount = { type: 'string', pattern: '^(0|[1-9][0-9]{0,11})\\.[0-9]{2}$' }

export const homeRailOperation = {
  id: 'travel.home.rail.review', effects: [], description: '往返居住地铁路票逐票核价。根据全批铁路原票车站，核对同车次对应等级的比价截图。原件可照常上传。',
  inputSchema: { type: 'object', additionalProperties: false, required: ['faceAmount','fareClass','ticket','otherTickets'],
    properties: { faceAmount: amount, fareClass: { enum: [...railClasses, '超标席别或舱位','待核实'] }, ticket,
      otherTickets: { type: 'array', items: ticket }, comparison: { type: 'object', additionalProperties: false,
        required: ['departure','destination','train','fareClass','eligibleAmount'], properties: { ...ticket.properties, fareClass: { enum: railClasses }, eligibleAmount: amount } } } }
}

export function reviewHomeRailFare(input) {
  const { ticket: original, otherTickets, fareClass, faceAmount, comparison } = input
  if (!original || !Array.isArray(otherTickets) || !homeRailOperation.inputSchema.properties.fareClass.enum.includes(fareClass)) throw Error('Provide the railway ticket and the other railway endpoints.')
  const regular = reviewTravelFare({ fareClass, faceAmount })
  const batch = [original, ...otherTickets]
  const anchored = batch.some(row => local(row.departure) || local(row.destination))
  const unknown = !anchored && batch.some(row => !endpoint(row.departure) || !endpoint(row.destination))
  const pending = reason => ({ claimedAmount: null, needsReview: true, status: reason, admitOriginal: true })
  if (unknown || fareClass === '待核实') return pending('ticket-evidence-incomplete')
  const routeReview = !anchored
  if (!comparison) {
    if (routeReview || regular.needsReview) return { claimedAmount: faceAmount, needsReview: true, status: 'provisional-face-amount',
      admitOriginal: true, note: '原票照常上传，暂按票面申领，请补同车次对应等级截图并复核实报金额。' }
    return { ...regular, admitOriginal: true }
  }
  const a = endpoint(original.departure), b = endpoint(original.destination)
  const x = endpoint(comparison.departure), y = endpoint(comparison.destination)
  const comparableRoute = routeReview ? ((local(x) && y === b) || (local(y) && x === a)) : (a === x && b === y)
  const expectedClass = fareClass === '超标席别或舱位'
    ? (/^[GDC]\d+$/iu.test(original.train?.trim() ?? '') ? '动车或高铁二等座' : undefined)
    : fareClass
  if (!a || !b || !x || !y || x === y || !comparableRoute || !original.train?.trim() ||
      original.train.trim().toUpperCase() !== comparison.train?.trim().toUpperCase() ||
      (comparison.travelDate && original.travelDate && comparison.travelDate !== original.travelDate) ||
      !railClasses.includes(comparison.fareClass) || (expectedClass && comparison.fareClass !== expectedClass)) return pending('comparison-mismatch')
  if (typeof comparison.eligibleAmount !== 'string' || !new RegExp(amount.pattern,'u').test(comparison.eligibleAmount)) return pending('amount-conflict')
  const result = reviewTravelFare({ fareClass, faceAmount, orderEligibleAmount: comparison.eligibleAmount })
  return { ...result, status: result.needsReview ? result.status : 'comparison-evidence', admitOriginal: true }
}
