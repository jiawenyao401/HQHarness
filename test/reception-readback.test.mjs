import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { patchReceptionReadback } from '../scripts/huaqing-cli/reception-readback-compat.mjs'

const raw = execFileSync('tar', ['-xOf', 'packages/huaqing-cli-dist/huaqing-cli-0.1.0-dev.73.tgz', 'package/dist/providers/oa/workflow-form-fill.js'], { encoding: 'utf8' })
const patched = patchReceptionReadback(raw)
const body = patched.slice(patched.indexOf('function snapshot('), patched.indexOf('\nfunction missingRequiredFields('))
const snapshot = new Function('readOaDraftRows', 'invalidTarget', body + '\nreturn snapshot;')((_form, rows) => rows, () => { throw Error('invalid') })
const fields = [{fieldId:'invoice',componentKey:'EinvoiceComponent'}, {fieldId:'workflow',componentKey:'Workflow'}, {fieldId:'money',componentKey:'Money'}]
const draft = (timing = '4 ms') => ({ form: {id:'form-1',updateTime:'now'}, rows: [
  {fieldId:'invoice',row:{rowId:'row-1',dataOptions:[{optionId:'inv-1',content:'票据',optionObj:{costTimeInfo:timing,amount:'400.00',buyer:'测试公司',number:'TEST-001'}}]}},
  {fieldId:'workflow',row:{dataOptions:[{optionId:'flow-1',optionObj:{costTimeInfo:timing,status:'draft'}}]}},
  {fieldId:'money',row:{content:'400.00'}}
] })

describe('reception readback snapshot', () => {
  it('keeps an identical plan across independently hydrated invoice and workflow timings without mutating the response', () => {
    const first=draft('4 ms'), second=draft('6 ms')
    expect(snapshot(first,fields)).toEqual(snapshot(second,fields))
    expect(first.rows[0].row.dataOptions[0].optionObj.costTimeInfo).toBe('4 ms')
  })
  it.each(['optionId','content','amount','buyer','number','rowId'])('still detects a changed invoice %s', key => {
    const changed=draft('6 ms'), row=changed.rows[0].row, option=row.dataOptions[0]
    if (key==='rowId') row.rowId='row-2'
    else if (key==='optionId' || key==='content') option[key]='changed'
    else option.optionObj[key]='changed'
    expect(snapshot(changed,fields)).not.toEqual(snapshot(draft(),fields))
  })
  it('preserves money, workflow status, schema and non-browser option metadata', () => {
    for (const change of [d=>d.rows[2].row.content='401.00', d=>d.rows[1].row.dataOptions[0].optionObj.status='submitted', d=>d.form.id='other']) {
      const d=draft();change(d);expect(snapshot(d,fields)).not.toEqual(snapshot(draft(),fields))
    }
    const d=draft(); d.rows[2].row.dataOptions=[{optionObj:{costTimeInfo:'business value'}}]
    expect(snapshot(d,fields).rows[2].row.dataOptions[0].optionObj.costTimeInfo).toBe('business value')
  })
  it('replays idempotently and refuses an unknown CLI source', () => {
    expect(patchReceptionReadback(patched)).toBe(patched)
    expect(()=>patchReceptionReadback(raw+'\nchanged')).toThrow('pinned')
  })
})
