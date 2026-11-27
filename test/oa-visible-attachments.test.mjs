import { test } from 'vitest'
import assert from 'node:assert/strict'
import { prepareAttachment, uploadIntoForm, splitAttachmentInput, attachmentUploadCatalog, attachmentShellGuard } from '../packages/hqharness-oa-cli/form-attachments.js'
const target = { workflowId: '1', requestId: '2', fieldId: '3', expected: null }
const field = value => ({ fieldId: '3', componentKey: 'FileComponent', subFormId: '-1', cliInput: 'supported', value })
const context = value => ({ workflowId: '1', requestId: '2', draftContinuation: 'editable', fields: [field(value)] })
const ok = data => ({ issue: null, envelope: { ok: true, data } })
const bad = () => ({ issue: null, envelope: { ok: false, error: { code: 'BLOCKED' } } })
const input = { path: '/tmp/a.ofd', sha256: 'a'.repeat(64) }
const prep = (targetArg, run) => prepareAttachment({ input, target: targetArg, run })
const invoke = (run, extra = {}) => uploadIntoForm({ input, key: 'same-key', prepared: { target, current: null }, run, ...extra })
test('missing target prevents file-library-only writes', async () => { const r = await prep(undefined, () => { throw Error('must not read/write') }); assert.equal(r.response.error.code, 'OA_ATTACHMENT_FORM_TARGET_REQUIRED') })
test('preparation reads only and returns exact frozen expected value', async () => { const calls=[];const r=await prep({workflowId:'1',requestId:'2'},async op=>{calls.push(op);return ok(context({optionIds:['8']}))});assert.deepEqual(calls,['oa.workflow.form.context']);assert.deepEqual(r.response.preparedAttachmentTarget.expected,{optionIds:['8']});assert.equal(r.response.uploaded,false) })
test('read-only draft and ambiguous fields stop before upload', async()=>{for(const c of [{...context(null),draftContinuation:'read-only'},{...context(null),fields:[field(null),{...field(null),fieldId:'4'}]}]) {const r=await prep({workflowId:'1',requestId:'2'},async()=>ok(c));assert.ok(r.response.error);assert.equal(r.response.userTaskComplete,false)}})
test('only upload/no processing does not authorize storageOnly', async()=>{const r=await prepareAttachment({input,storageOnly:true,humanText:'只上传附件，不用处理',run:()=>{throw Error()}});assert.ok(r.response.error);assert.deepEqual(await prepareAttachment({input,storageOnly:true,humanText:'只存文件库，不挂表',run:()=>{throw Error()}}),{storageOnly:true})})
test('ordinary upload binds then independently reads preserving old ids',async()=>{let saved;const calls=[];const r=await invoke(async(op,v)=>{calls.push(op);if(op==='oa.file.upload')return ok({fileId:'9',execution:{executionId:'u'}});if(op==='oa.file.info')return ok({items:[{fileId:'9',module:'document'}],missingFileIds:[]});if(op==='oa.workflow.form.fill'){saved=v;return ok({saved:true,execution:{executionId:'b'}})}return ok(context({optionIds:['8','9']}))},{prepared:{target:{...target,expected:{optionIds:['8']}},current:{optionIds:['8']}}});assert.equal(r.userTaskComplete,true);assert.deepEqual(saved.fields,[{fieldId:'3',expected:{optionIds:['8']},value:{optionIds:['8','9']}}]);assert.deepEqual(calls,['oa.file.upload','oa.file.info','oa.workflow.form.fill','oa.workflow.form.context'])})
test('an upload receipt alone is incomplete after binding failure',async()=>{const r=await invoke(async op=>op==='oa.file.upload'?ok({fileId:'9',execution:{executionId:'u'}}):op==='oa.file.info'?ok({items:[{fileId:'9',module:'document'}],missingFileIds:[]}):bad());assert.equal(r.userTaskComplete,false);assert.equal(r.formAttachment.uploadExecutionId,'u');assert.deepEqual(r.formAttachment.bindingInput.fields[0].expected,null)})
test('missing live attachment or dropped previous id cannot report complete',async()=>{for(const value of [null,{optionIds:['9']}]){const r=await invoke(async op=>op==='oa.file.upload'?ok({fileId:'9'}):op==='oa.file.info'?ok({items:[{fileId:'9',module:'document'}],missingFileIds:[]}):op==='oa.workflow.form.fill'?ok({saved:true}):ok(context(value)),{prepared:{target:{...target,expected:{optionIds:['8']}},current:{optionIds:['8']}}});assert.equal(r.error.code,'OA_ATTACHMENT_READBACK_NOT_CONFIRMED')}})
test('uncertain upload must not bind or retry',async()=>{const calls=[];const r=await invoke(async op=>{calls.push(op);return bad()});assert.equal(r.userTaskComplete,false);assert.deepEqual(calls,['oa.file.upload'])})
test('stale expected stops before fresh upload',async()=>{const calls=[];const r=await invoke(async op=>{calls.push(op);return bad()},{prepared:{target,current:{optionIds:['8']}}});assert.equal(r.error.code,'OA_ATTACHMENT_FORM_CHANGED');assert.deepEqual(calls,['operations.status'])})
test('reuse original successful upload through read-only reconciliation',async()=>{const calls=[];const r=await invoke(async op=>{calls.push(op);return op==='operations.reconcile'?ok({fileId:'9',execution:{executionId:'u'}}):op==='oa.file.info'?ok({items:[{fileId:'9',module:'document'}],missingFileIds:[]}):op==='oa.workflow.form.fill'?ok({saved:true}):ok(context({optionIds:['9']}))},{uploadExecutionId:'u'});assert.equal(r.userTaskComplete,true);assert.ok(!calls.includes('oa.file.upload'))})
test('process failure retains upload receipt and binding input',async()=>{const r=await invoke(async op=>{if(op==='oa.file.upload')return ok({fileId:'9',execution:{executionId:'u'}});if(op==='oa.file.info')return ok({items:[{fileId:'9',module:'document'}],missingFileIds:[]});throw Error('lost response')});assert.equal(r.userTaskComplete,false);assert.equal(r.formAttachment.fileId,'9');assert.ok(r.formAttachment.bindingInput)})
test('already attached successful receipt requires no second form write',async()=>{const calls=[];const r=await invoke(async op=>{calls.push(op);return op==='operations.reconcile'?ok({fileId:'9'}):op==='oa.file.info'?ok({items:[{fileId:'9',module:'document'}],missingFileIds:[]}):ok(context({optionIds:['9']}))},{uploadExecutionId:'u',prepared:{target:{...target,expected:{optionIds:['9']}},current:{optionIds:['9']}}});assert.equal(r.userTaskComplete,true);assert.ok(!calls.includes('oa.workflow.form.fill'))})
test('host extension removed from business input and published in schema',()=>{assert.deepEqual(splitAttachmentInput({...input,attachmentTarget:target}).uploadInput,input);const c=attachmentUploadCatalog({inputSchema:{properties:{path:{type:'string'}}}});assert.ok(c.inputSchema.properties.attachmentTarget);assert.ok(c.inputSchema.properties.path)})

test('file metadata missing id cannot bind',async()=>{const calls=[];const r=await invoke(async op=>{calls.push(op);return op==='oa.file.upload'?ok({fileId:'9'}):ok({items:[],missingFileIds:['9']})});assert.equal(r.error.code,'OA_ATTACHMENT_FILE_NOT_VERIFIED');assert.ok(!calls.includes('oa.workflow.form.fill'))})

test('appends a reconciled terminal upload using the live host field representation', async () => {
  for (const [terminal, host] of [['fileIds', 'optionIds'], ['optionIds', 'fileIds']]) {
    const calls = []
    const prepared = await prep({ ...target, expected: { [terminal]: ['8'] } }, async () => ok(context({ [host]: ['8'] })))
    const result = await invoke(async (op, args) => {
      calls.push(op)
      if (op === 'operations.reconcile') return ok({ fileId: '9' })
      if (op === 'oa.file.info') return ok({ items: [{ fileId: '9', module: 'document' }] })
      if (op === 'oa.workflow.form.fill') {
        assert.deepEqual(args.fields, [{ fieldId: '3', expected: { [host]: ['8'] }, value: { [host]: ['8', '9'] } }])
        return ok({ saved: true })
      }
      return ok(context({ [host]: ['8', '9'] }))
    }, { prepared, uploadExecutionId: 'original' })
    assert.equal(result.userTaskComplete, true)
    assert.deepEqual(calls, ['operations.reconcile', 'oa.file.info', 'oa.workflow.form.fill', 'oa.workflow.form.context'])
  }
})

test('routes a supplemental shell upload through form approval and permits read-only commands', () => {
  const guard = command => attachmentShellGuard('bash', { command }, '再补充一个附件')
  assert.match(guard('cd /tmp && huaqing-attachments oa file upload --input a.json --yes'), /attachmentTarget/)
  assert.match(guard('huaqing operations apply prior --input binding.json --yes'), /attachmentTarget/)
  assert.equal(guard('huaqing-attachments oa file upload --help'), undefined)
  assert.equal(guard('huaqing oa workflow form context'), undefined)
})
