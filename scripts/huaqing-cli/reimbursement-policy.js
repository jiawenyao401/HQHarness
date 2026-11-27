// Installed alongside the DSH CLI's expense adapters.
import { CliError } from '../../runtime/errors.js'

function reject(code, message) {
  throw new CliError(code, message, { exitCode: 2 })
}

export function requireSelf(operator, reimbursee) {
  if (!operator || operator !== reimbursee) reject('OA_EXPENSE_SELF_REQUIRED', '本单报销人必须是当前已核验的 OA 操作者本人。')
}

export const applicationProofSchema = {
  type: 'object', additionalProperties: false, required: ['sha256', 'subcompanyId'],
  properties: {
    sha256: { type: 'string', pattern: '^[a-f0-9]{64}$', description: '本次已读出差申请单原件摘要，与支持附件一致。' },
    subcompanyId: { type: 'string', pattern: '^[1-9][0-9]{0,127}$', description: '按申请单单位精确核对的 OA 单位 ID。' }
  }
}

export function requireApplication(input) {
  const proof = input.applicationProof
  if (!proof || !input.fillApplicantOrganization ||
      !input.materials.some(m => m.kind === 'support' && m.sha256 === proof.sha256)) {
    reject('OA_EXPENSE_APPLICATION_REQUIRED', '请提供本次出差申请单原件，核对人员与申请单位，再创建差旅报销草稿。')
  }
}

export function requireApplicationUnit(proof, organization) {
  if (!organization || organization.subcompanyId !== proof?.subcompanyId) {
    reject('OA_EXPENSE_APPLICATION_UNIT_MISMATCH', '出差申请单单位与将写入 OA 的申请单位不一致，请核实。')
  }
}

const baoding = '中国/河北省/保定市'
// Store the verified endpoint in the row note because OA's city picker ends at prefecture level.
const endpoint = /(?:^|[；;])雄安端[=＝](雄安新区|雄安站|白洋淀站|容城县|雄县|安新县)(?:[；;]|$)/u
export function validateRoundTrip(trips) {
  if (trips.length !== 2) reject('OA_HOME_ROUND_TRIP_REQUIRED', '请提供去、返两段行程，每个方向一行，可含多张票。')
  const [out, back] = trips
  if (!out.residence?.optionId || out.residence.optionId !== back.residence?.optionId ||
      out.destination?.optionId !== out.residence.optionId || back.origin?.optionId !== out.residence.optionId) {
    reject('OA_HOME_RESIDENCE_MISMATCH', '请确认固定居住城市，去程终点和返程起点都须对应此居住地。')
  }
  if (out.origin?.content !== baoding || back.destination?.content !== baoding ||
      !trips.every(trip => endpoint.test(trip.note ?? ''))) {
    reject('OA_HOME_XIONGAN_ENDPOINT_REQUIRED', '逐方向核对雄安端地点。选择 OA 保定市，并在去、返行备注各写“雄安端=已核实具体地点”。')
  }
  const outwardEnd = out.arrivalTime ?? out.departureTime
  const returnStart = back.departureTime ?? back.arrivalTime
  if (outwardEnd && returnStart && outwardEnd > returnStart) {
    reject('OA_HOME_TRIP_ORDER_INVALID', '返程出发早于去程到达，请核实日期和时刻。')
  }
}

export function validateSavedRoute({ indexes, input, fields, at, recordedHour }) {
  const trips = [...indexes].sort((a, b) => a - b).map(i => {
    const update = input.rows?.find(r => r.dataIndex === i) ?? {}
    const trip = {}
    for (const name of ['origin', 'destination', 'residence']) {
      const saved = at(fields[name], i)?.dataOptions[0]
      if (name === 'residence' && saved?.optionId && update.residence && saved.optionId !== update.residence.optionId) {
        reject('OA_HOME_RESIDENCE_LOCKED', '已保存的居住城市与本次修改不一致，请核实原单。')
      }
      trip[name] = update[name] ?? saved
    }
    trip.note = update.note ?? at(fields.pending, i)?.content
    for (const name of ['departureTime', 'arrivalTime']) trip[name] = update[name] ?? recordedHour(at(fields[name], i)?.content)
    return trip
  })
  validateRoundTrip(trips)
}
