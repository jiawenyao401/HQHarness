// Calendar dates and local clock hours on the OA form. Estimates retain their evidence.
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const hour = { type: 'integer', minimum: 0, maximum: 23 }
const text = { type: 'string', minLength: 1, maxLength: 240 }
export const travelTimeOperation = {
  id: 'travel.time.review', effects: [],
  description: '核对普通差旅单段的日期和小时，输出实测、暂填、估算及待补依据。未定年份请用 partialDate。',
  inputSchema: { type: 'object', additionalProperties: false, required: ['timeZone'], properties: {
    previousArrival: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2} (?:[01]\\d|2[0-3])$' }, railScope: { enum: ['同省','跨省'] },
    timeZone: text, departureDate: date, arrivalDate: date, partialDate: text, departureHour: hour, arrivalHour: hour,
    estimate: { type: 'object', additionalProperties: false, required: ['distanceKm','speedKmh','basis'], properties: {
      distanceKm: { type: 'number', exclusiveMinimum: 0 }, speedKmh: { type: 'number', exclusiveMinimum: 0 }, basis: text
    } }
  } }
}

export function reviewTravelTime(input, now = new Date()) {
  const calendarDay = d => /^\d{4}-\d{2}-\d{2}$/u.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d
  if (!input || typeof input.timeZone !== 'string' || !input.timeZone.trim() ||
      [input.departureDate, input.arrivalDate].some(d => d !== undefined && !calendarDay(d)) ||
      [input.departureHour, input.arrivalHour].some(h => h !== undefined && (!Number.isInteger(h) || h < 0 || h > 23))) {
    throw Error('Provide valid trip dates, local clock hours and a time zone.')
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: input.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  if (input.partialDate) return { pending: ['核实不完整日期 ' + input.partialDate], notes: [] }
  const notes = [], pending = []
  const departureDate = input.departureDate ?? (input.arrivalDate ? undefined : today)
  if (!departureDate) return { pending: ['已知到达日期，仍需核实出发日期'], notes }
  if (!input.departureDate) notes.push('出行日期按当地当天暂填')
  let departureHour = input.departureHour ?? 12
  if (input.arrivalHour !== undefined && input.departureHour === undefined && (input.arrivalDate ?? departureDate) === departureDate)
    departureHour = Math.min(departureHour, input.arrivalHour - 1)
  if (input.previousArrival) {
    const [day, h] = input.previousArrival.split(' ')
    if (!calendarDay(day) || !/^(?:[01]\d|2[0-3])$/u.test(h)) throw Error('Invalid preceding arrival.')
    if (day > departureDate || (day === departureDate && input.departureHour !== undefined && departureHour <= Number(h)))
      return { pending: ['前后两段的已知时刻冲突，请核对'], notes }
    if (day === departureDate && input.departureHour === undefined) departureHour = Math.max(departureHour, Number(h) + 1)
  }
  if (departureHour < 0 || departureHour > 23) return { pending: ['已知日期内无法安排有序时刻，请核对'], notes }
  if (input.departureHour === undefined) notes.push('出发时刻暂填' + departureHour + '时')
  let arrivalDate = input.arrivalDate ?? departureDate, arrivalHour = input.arrivalHour
  if (arrivalHour === undefined && input.departureHour !== undefined) {
    const e = input.estimate
    if (e) {
      if (![e.distanceKm,e.speedKmh].every(v => Number.isFinite(v) && v > 0) || typeof e.basis !== 'string' || !e.basis.trim()) throw Error('An estimate requires distance, speed and a source.')
      const duration = e.distanceKm / e.speedKmh
      const end = new Date(Date.parse(departureDate) + Math.ceil(departureHour + duration) * 3600000)
      if (!Number.isFinite(end.valueOf())) throw Error('Invalid estimated duration.')
      const estimatedDate = end.toISOString().slice(0,10)
      if (input.arrivalDate && input.arrivalDate !== estimatedDate) pending.push('估算与已知到达日期冲突')
      else {
        arrivalDate = estimatedDate
        arrivalHour = end.getUTCHours()
        notes.push('到达时刻估算并向上取整到小时：' + e.distanceKm + '公里，' + e.speedKmh + '公里/小时，依据' + e.basis)
      }
    } else if (['同省','跨省'].includes(input.railScope)) {
      const hours = input.railScope === '同省' ? 2 : 4
      const end = new Date(Date.parse(departureDate) + (departureHour + hours) * 3600000)
      const day = end.toISOString().slice(0,10)
      if (input.arrivalDate && input.arrivalDate !== day) pending.push('铁路估算与已知日期冲突')
      else { arrivalDate = day; arrivalHour = end.getUTCHours(); notes.push(input.railScope + '铁路暂估' + hours + '小时') }
    } else pending.push('缺少到达时刻和可靠耗时依据')
  } else if (arrivalHour === undefined) {
    arrivalHour = arrivalDate === departureDate ? departureHour + 1 : 12
    if (arrivalHour === 24) {
      if (input.arrivalDate) return { pending: ['已知日期内无法安排到达时刻'], notes }
      arrivalDate = new Date(Date.parse(departureDate) + 86400000).toISOString().slice(0,10)
      arrivalHour = 0
    }
    notes.push('到达时刻暂填' + arrivalHour + '时')
  }
  if (arrivalDate < departureDate || (arrivalDate === departureDate && arrivalHour <= departureHour)) {
    pending.push('行程日期或小时顺序矛盾，请核对')
    return { pending, notes }
  }
  const clock = (d, h) => d + ' ' + String(h).padStart(2,'0')
  return { departure: clock(departureDate, departureHour), ...(arrivalHour === undefined ? {} : { arrival: clock(arrivalDate, arrivalHour) }), notes, pending }
}
