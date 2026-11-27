import { expect, it } from 'vitest'
import { reviewTravelFare } from '../packages/hqharness-oa-cli/travel-policy.js'

const review = (fareClass, extra = {}) => reviewTravelFare({ fareClass, faceAmount: '900.00', ...extra })
it.each(['硬座', '硬卧', '动车或高铁二等座', '全列软席列车二等软座', '非旅游船三等舱', '经济舱', '其他凭票交通'])(
  'FARE-01 admits %s at face value', fareClass => {
    expect(review(fareClass)).toEqual({ claimedAmount: '900.00', needsReview: false, status: 'within-policy' })
  })
it.each(['超标席别或舱位','旅游船','出租汽车'])('FARE-02 preserves %s with review until order evidence is available', fareClass => {
  expect(review(fareClass)).toMatchObject({ claimedAmount: '900.00', needsReview: true })
  expect(review(fareClass, { orderEligibleAmount: '650.37' })).toMatchObject({ claimedAmount: '650.37', status: 'order-evidence' })
})
it.each(['900.01','22.001','-1.00',650])('FARE-03 refuses conflicting or invalid screenshot amount %s', orderEligibleAmount => {
  expect(review('超标席别或舱位', { orderEligibleAmount })).toMatchObject({ claimedAmount: null, needsReview: true })
})
it('FARE-04 preserves zero eligible amount without substituting face value', () => {
  expect(review('超标席别或舱位', { orderEligibleAmount: '0.00' }).claimedAmount).toBe('0.00')
})
it('FARE-05 leaves a ticket whose seat class is unknown pending review', () => {
  expect(review('待核实')).toMatchObject({ claimedAmount: null, needsReview: true })
})

import { reviewTravelTime } from '../packages/hqharness-oa-cli/travel-time.js'

const time = input => reviewTravelTime({ timeZone: 'Asia/Shanghai', ...input }, new Date('2026-11-24T17:00:00Z'))

it('T01 takes the local day and starts at noon and marks provisional hours', () => {
  expect(time({})).toMatchObject({ departure: '2026-11-25 12', arrival: '2026-11-25 13', notes: expect.arrayContaining(['出行日期按当地当天暂填','到达时刻暂填13时']) })
  expect(time({ departureDate: '2026-09-10' }).departure).toBe('2026-09-10 12')
  expect(time({ partialDate: '09-10' }).departure).toBeUndefined()
})
it('T02 rolls an evidenced estimate across midnight and preserves uncertainty without evidence', () => {
  const input = { departureDate: '2026-11-10', departureHour: 23 }
  const estimate = { distanceKm: 680, speedKmh: 100, basis: '已核实铁路距离和运行速度' }
  expect(time({ ...input, estimate })).toMatchObject({ departure: '2026-11-10 23', arrival: '2026-11-11 06', pending: [] })
  expect(time(input).arrival).toBeUndefined()
  expect(time({ ...input, arrivalDate: '2026-11-12', estimate }).arrival).toBeUndefined()
  expect(time({ ...input, arrivalDate: '2026-11-11', arrivalHour: 6 })).toMatchObject({ arrival: '2026-11-11 06', notes: [] })
})

const ticket = { orderId: 'REF-1', passenger: '甲', departure: '南京', destination: '上海', travelDate: '2026-09-11' }
const screenshot = { ...ticket, eligibleAmount: '650.00' }
const withOrders = (...orderEvidence) => review('超标席别或舱位', { ticket, orderEvidence })
it.each(['orderId', 'passenger', 'departure', 'destination', 'travelDate'])('F04 holds the claim when screenshot %s conflicts', field => {
  expect(withOrders({ ...screenshot, [field]: '不同' })).toEqual({ claimedAmount: null, status: 'order-identity-unverified', needsReview: true })
})
it('F04 distinguishes confirmed, contradictory and insufficient order evidence', () => {
  expect(withOrders(screenshot, { ...screenshot, eligibleAmount: '651.00' }).status).toBe('amount-conflict')
  expect(withOrders({ passenger: '甲', eligibleAmount: '650.00' }).status).toBe('order-identity-unverified')
  expect(withOrders(screenshot, screenshot)).toMatchObject({ status: 'order-evidence', claimedAmount: '650.00' })
  const { orderId, ...routeOnly } = screenshot
  expect(withOrders(routeOnly).claimedAmount).toBe('650.00')
  expect(withOrders({ orderId, eligibleAmount: '0.00' }).claimedAmount).toBe('0.00')
})

import { reviewHomeRailFare } from '../packages/hqharness-oa-cli/home-rail-fare.js'
const rail = { faceAmount:'100.00', fareClass:'动车或高铁二等座', ticket:{departure:'白沟站',destination:'石家庄站',train:'G123',travelDate:'2026-11-25'},otherTickets:[] }
const comparison = {departure:'白洋淀',destination:'石家庄',train:'G123',fareClass:'动车或高铁二等座',eligibleAmount:'75.25',travelDate:'2026-11-25'}
it('NKQT-174 admits the original and uses the comparable Xiongan fare in either direction',()=>{
  expect(reviewHomeRailFare(rail)).toMatchObject({admitOriginal:true,claimedAmount:'100.00',needsReview:true})
  expect(reviewHomeRailFare({...rail,comparison})).toMatchObject({claimedAmount:'75.25',needsReview:false})
  const back={...rail,ticket:{...rail.ticket,departure:'石家庄',destination:'白沟'}}
  expect(reviewHomeRailFare({...back,comparison:{...comparison,departure:'石家庄站',destination:'雄安站'}}).claimedAmount).toBe('75.25')
  expect(reviewHomeRailFare({...rail,otherTickets:[{departure:'雄安站',destination:'保定'}]}).needsReview).toBe(false)
  expect(reviewHomeRailFare({...rail,otherTickets:[{}]}).claimedAmount).toBeNull()
})
it.each([{train:'G124'},{destination:'北京'},{departure:'白沟'},{travelDate:'2026-11-26'},
  {fareClass:'硬卧'},{eligibleAmount:'100.01'}])('NKQT-174 holds incompatible comparison %j',change=>{
  expect(reviewHomeRailFare({...rail,comparison:{...comparison,...change}})).toMatchObject({claimedAmount:null,admitOriginal:true,needsReview:true})
})
it('NKQT-174 uses standard-class screenshot for a premium ticket and keeps a missing screenshot provisional',()=>{
  const premium={...rail,fareClass:'超标席别或舱位'}
  expect(reviewHomeRailFare({...premium,comparison}).claimedAmount).toBe('75.25')
  expect(reviewHomeRailFare({...premium,comparison:{...comparison,fareClass:'硬卧'}}).status).toBe('comparison-mismatch')
  expect(reviewHomeRailFare(premium).needsReview).toBe(true)
})
it('reads the G1713 second-class prices from the two NKQT-174 order screenshots',()=>{
  const original={...rail,faceAmount:'93.00',ticket:{departure:'白沟',destination:'石家庄',travelDate:'2026-11-24',train:'G1713'}}
  const alternative={...comparison,train:'G1713',travelDate:'2026-11-24',eligibleAmount:'89.50'}
  expect(reviewHomeRailFare(original)).toMatchObject({claimedAmount:'93.00',needsReview:true,admitOriginal:true})
  expect(reviewHomeRailFare({...original,comparison:alternative})).toMatchObject({claimedAmount:'89.50',needsReview:false,admitOriginal:true})
})
it('NKQT-161 sequences missing hours and preserves confirmed times, including a midnight estimate',()=>{
  expect(time({previousArrival:'2026-11-25 13'})).toMatchObject({departure:'2026-11-25 14',arrival:'2026-11-25 15'})
  expect(time({departureHour:23,railScope:'跨省'})).toMatchObject({departure:'2026-11-25 23',arrival:'2026-11-26 03'})
  expect(time({departureHour:9,railScope:'同省'}).arrival).toBe('2026-11-25 11')
  expect(time({arrivalHour:8})).toMatchObject({departure:'2026-11-25 07',arrival:'2026-11-25 08'})
  expect(time({departureHour:10,previousArrival:'2026-11-25 10'}).pending.length).toBeGreaterThan(0)
  expect(time({departureHour:10,arrivalHour:10}).pending.length).toBeGreaterThan(0)
})
