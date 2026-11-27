import { expect, it } from 'vitest'
import { validateRoundTrip, requireApplication, requireApplicationUnit, requireSelf } from '../.build/huaqing-cli/dist/compat/oa-expense/reimbursement-policy.js'

const office = {optionId:'1,2,3',content:'中国/河北省/保定市'}
const home = {optionId:'1,2,4',content:'中国/河北省/石家庄市'}
function roundTrip() {
  return [
    {origin:office,destination:home,residence:home,note:'雄安端=雄县',departureTime:'2026-11-01 18'},
    {origin:home,destination:office,residence:home,note:'雄安端=安新县',arrivalTime:'2026-11-03 11'}
  ]
}

it.each(['自驾 ETC','客车','铁路、客车联运'])('accepts two directions with multiple %s documents', transport => {
  const rows = roundTrip().map(row=>({...row,transport,documentCount:3}))
  expect(()=>validateRoundTrip(rows)).not.toThrow()
})
it('rejects reverse chronology using the known times even when both inner times are absent',()=>{
  const rows=roundTrip()
  rows[1].arrivalTime='2026-10-30 09'
  expect(()=>validateRoundTrip(rows)).toThrow(expect.objectContaining({code:'OA_HOME_TRIP_ORDER_INVALID'}))
})
it('rejects a city label without evidence of the Xiongan endpoint',()=>{
  const rows=roundTrip()
  rows[0].note='单据寄到雄县'
  expect(()=>validateRoundTrip(rows)).toThrow(expect.objectContaining({code:'OA_HOME_XIONGAN_ENDPOINT_REQUIRED'}))
})
it('requires both an attached application digest and the same OA unit',()=>{
  const proof={sha256:'a'.repeat(64),subcompanyId:'123'}
  expect(()=>requireApplication({applicationProof:proof,fillApplicantOrganization:true,materials:[{kind:'invoice',sha256:proof.sha256}]})).toThrow()
  expect(()=>requireApplication({applicationProof:proof,fillApplicantOrganization:true,materials:[{kind:'support',sha256:proof.sha256}]})).not.toThrow()
  expect(()=>requireApplicationUnit(proof,{subcompanyId:'321'})).toThrow()
  expect(()=>requireApplicationUnit(proof,{subcompanyId:'123'})).not.toThrow()
})
it('uses OA person IDs even when two people share a name',()=>{
  expect(()=>requireSelf('501','502')).toThrow(expect.objectContaining({code:'OA_EXPENSE_SELF_REQUIRED'}))
  expect(()=>requireSelf('501','501')).not.toThrow()
})
