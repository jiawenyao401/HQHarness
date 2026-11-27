// The caller supplies the fare class and any comparable fare from the original order.
const standard = new Set(['硬座', '硬卧', '动车或高铁二等座', '全列软席列车二等软座', '非旅游船三等舱', '经济舱', '其他凭票交通'])
const classes = [...standard, '超标席别或舱位', '出租汽车', '旅游船', '待核实']
const farePattern = '^(?:0|[1-9][0-9]{0,11})\\.[0-9]{2}$'
const money = { type: 'string', pattern: farePattern }
const validMoney = value => typeof value === 'string' && new RegExp(farePattern, 'u').test(value)
const cents = value => BigInt(value.replace('.', ''))
const identifier = { type: 'string', minLength: 1, maxLength: 160 }
const identityFields = ['invoiceNumber', 'orderId', 'passenger', 'departure', 'destination', 'travelDate']
const identity = Object.fromEntries(identityFields.map(key => [key, identifier]))
const ticketSchema = { type: 'object', additionalProperties: false, properties: identity }
const orderSchema = { ...ticketSchema, required: ['eligibleAmount'], properties: { ...identity, eligibleAmount: money } }

function matchesTicket(ticket, order) {
  if (!ticket || !order) return false
  const shared = new Set()
  for (const field of identityFields) {
    const a = ticket[field], b = order[field]
    if (a === undefined || b === undefined) continue
    if (typeof a !== 'string' || typeof b !== 'string' || !a.trim() || a.trim() !== b.trim()) return false
    shared.add(field)
  }
  return shared.has('invoiceNumber') || shared.has('orderId') ||
    ['passenger', 'departure', 'destination', 'travelDate'].every(key => shared.has(key))
}

export const travelPolicyOperation = {
  id: 'travel.fare.review', description: '按普通差旅票种和对应订单截图核对草稿申领额。逐张调用，金额使用两位小数。', effects: [],
  inputSchema: { type: 'object', additionalProperties: false, required: ['fareClass', 'faceAmount'],
    properties: { fareClass: { enum: classes }, faceAmount: money, orderEligibleAmount: money,
      ticket: ticketSchema, orderEvidence: { type: 'array', minItems: 1, items: orderSchema } } }
}

export function reviewTravelFare(input) {
  if (!input || !classes.includes(input.fareClass) || !validMoney(input.faceAmount) ||
      Object.keys(input).some(key => !['fareClass', 'faceAmount', 'orderEligibleAmount', 'ticket', 'orderEvidence'].includes(key))) {
    throw new Error('Provide the classified fare and its nonnegative face amount with two decimal places.')
  }
  const { fareClass, faceAmount, ticket, orderEvidence } = input
  let { orderEligibleAmount } = input
  if (orderEvidence !== undefined) {
    if (!Array.isArray(orderEvidence) || !orderEvidence.length || !orderEvidence.every(order => matchesTicket(ticket, order))) {
      return { claimedAmount: null, status: 'order-identity-unverified', needsReview: true }
    }
    const amounts = new Set(orderEvidence.map(order => order.eligibleAmount))
    if (orderEligibleAmount !== undefined) amounts.add(orderEligibleAmount)
    if (amounts.size !== 1 || !validMoney(orderEvidence[0].eligibleAmount)) {
      return { claimedAmount: null, status: 'amount-conflict', needsReview: true }
    }
    orderEligibleAmount = orderEvidence[0].eligibleAmount
  }
  if (orderEligibleAmount !== undefined && (!validMoney(orderEligibleAmount) || cents(orderEligibleAmount) > cents(faceAmount))) {
    return { claimedAmount: null, status: 'amount-conflict', needsReview: true }
  }
  if (fareClass === '待核实') return { claimedAmount: null, status: 'fare-class-missing', needsReview: true }
  if (standard.has(fareClass)) return { claimedAmount: orderEligibleAmount ?? faceAmount, status: 'within-policy', needsReview: false }
  if (orderEligibleAmount !== undefined) return { claimedAmount: orderEligibleAmount, status: 'order-evidence', needsReview: false }
  return { claimedAmount: faceAmount, status: 'provisional-face-amount', needsReview: true }
}
