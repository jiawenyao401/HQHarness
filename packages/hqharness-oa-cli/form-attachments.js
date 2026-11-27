import { createHash } from 'node:crypto'

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const id = v => typeof v === 'string' && /^[1-9][0-9]{0,127}$/u.test(v)
const ids = v => v === null ? [] : record(v) && Object.keys(v).length === 1 &&
  ['fileIds', 'optionIds'].some(k => Array.isArray(v[k]) && v[k].every(id)) ? (v.fileIds ?? v.optionIds) : null
const same = (a, b) => a && b && a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])
const data = r => r?.issue == null && r?.envelope?.ok === true ? r.envelope.data : undefined
const stop = (code, message, extra = {}) => ({ userTaskComplete: false, formAttachment: { attached: false, ...extra },
  error: { code, message, retryable: false } })

export function attachmentUploadCatalog(operation) {
  return { ...operation, description: 'Upload a supporting PDF/OFD/Word and attach it to the current editable form, preserving existing attachments. File-library storage alone is incomplete. Read the current form and pass attachmentTarget; preparation returns the exact expected value before any write. No invoice admission or OCR.',
    inputSchema: { ...operation.inputSchema, properties: { ...operation.inputSchema.properties,
      attachmentTarget: { type: 'object', additionalProperties: false, required: ['workflowId', 'requestId'], properties: {
        workflowId: { type: 'string' }, requestId: { type: 'string' }, fieldId: { type: 'string' },
        expected: { description: 'Exact attachment value returned by preparation or live form.context; pass null for empty.', anyOf: [{ type: 'null' },
          { type: 'object', additionalProperties: false, required: ['fileIds'], properties: { fileIds: { type: 'array', items: { type: 'string' } } } },
          { type: 'object', additionalProperties: false, required: ['optionIds'], properties: { optionIds: { type: 'array', items: { type: 'string' } } } }] } } },
      uploadExecutionId: { type: 'string', description: 'Reuse an existing successful ordinary upload: original execution ID for this exact path and SHA-256. Never re-upload an uncertain file.' },
      storageOnly: { type: 'boolean', description: 'Only when the human explicitly requests file-library-only storage without attaching to a form.' }
    } } }
}

export function splitAttachmentInput(input) {
  const { attachmentTarget, storageOnly, uploadExecutionId, ...uploadInput } = input
  return { attachmentTarget, storageOnly, uploadExecutionId, uploadInput }
}

// Preparation is read-only. The model must include the returned expected value
// in its next durable tool call, so recovery never guesses a new baseline.
export async function prepareAttachment({ input, target, storageOnly, humanText, run }) {
  if (storageOnly === true) {
    const explicit = /只(?:存|放|保存|上传到).{0,6}文件库|不(?:要)?挂(?:到)?(?:表单|表)|不要.{0,4}(?:关联|放到)表单|(?:storage|library)[ -]only/iu.test(humanText ?? '')
    return explicit ? { storageOnly: true } : { response: stop('OA_ATTACHMENT_STORAGE_ONLY_NOT_AUTHORIZED', '“只上传、不用处理”仍表示挂到当前表单；只有用户明确要求只存文件库时才可 storageOnly。') }
  }
  if (!record(target) || !id(target.workflowId) || !id(target.requestId)) return { response: stop('OA_ATTACHMENT_FORM_TARGET_REQUIRED',
    '先读取当前会话正在办理的原单及 oa.workflow.form.context，传 attachmentTarget.workflowId/requestId。不要新建单据，也不要把文件库回执当作挂表成功。') }
  const read = await run('oa.workflow.form.context', { workflowId: target.workflowId, requestId: target.requestId })
  const context = data(read)
  if (!context) return { response: stop('OA_ATTACHMENT_FORM_READ_FAILED', '尚未上传：读取原单失败。', { contextResult: read }) }
  if (context.requestId !== target.requestId || context.workflowId !== target.workflowId || context.draftContinuation !== 'editable') {
    return { response: stop('OA_ATTACHMENT_FORM_NOT_EDITABLE', '尚未上传：目标不是当前可编辑原单。') }
  }
  const fields = context.fields?.filter(f => f.componentKey === 'FileComponent' && f.subFormId === '-1' &&
    f.cliInput === 'supported' && (target.fieldId === undefined || f.fieldId === target.fieldId)) ?? []
  if (fields.length !== 1 || ids(fields[0].value) === null) return { response: stop('OA_ATTACHMENT_FIELD_REQUIRED',
    '尚未上传：需从实时表单中选择唯一可编辑附件字段。', { candidates: fields.map(f => ({ fieldId: f.fieldId, name: f.name })) }) }
  const field = fields[0]
  if (!Object.hasOwn(target, 'expected')) return { response: { userTaskComplete: false, uploaded: false,
    formAttachment: { attached: false, requestId: target.requestId, fieldId: field.fieldId },
    preparedAttachmentTarget: { workflowId: target.workflowId, requestId: target.requestId, fieldId: field.fieldId, expected: field.value },
    nextAction: '用相同文件、SHA-256、幂等键再次调用 oa.file.upload，将 preparedAttachmentTarget 原样传入 input.attachmentTarget；宿主将上传并挂原单，独立回读后才报告完成。已有成功上传用 uploadExecutionId 复用。' } }
  if (ids(target.expected) === null) return { response: stop('OA_ATTACHMENT_EXPECTED_INVALID', 'expected 必须是实时附件字段值。') }
  return { target: { ...target, fieldId: field.fieldId }, current: field.value }
}

export async function uploadIntoForm({ input, prepared, uploadExecutionId, key, run: dispatch }) {
  const run = async (...args) => { try { return await dispatch(...args) } catch (error) { return { issue: 'process-error', error: { code: error?.code ?? 'OA_ATTACHMENT_PROCESS_ERROR', message: String(error?.message ?? error) } } } }
  if (prepared.storageOnly) {
    const uploaded = await run('oa.file.upload', input, { confirm: true, idempotencyKey: key })
    return { ...uploaded, userTaskComplete: false, formAttachment: { attached: false, storageOnly: true },
      nextAction: '文件仅存文件库；未挂到任何表单，不得表述为已在表单中可见。' }
  }
  const target = prepared.target
  const original = ids(target.expected)
  const bindingKey = 'form-attachment-' + createHash('sha256').update(JSON.stringify([key, target.workflowId, target.requestId, target.fieldId])).digest('hex')
  // A changed baseline is rejected before a fresh remote upload. On retry the
  // tracked binding can prove a previous write; its original input is retained.
  if (!same(original, ids(prepared.current))) {
    const status = await run('operations.status', { operation: 'oa.workflow.form.fill', idempotencyKey: bindingKey })
    if (!data(status)?.executionId) return stop('OA_ATTACHMENT_FORM_CHANGED', '原单附件已变化。尚未上传；重新读表并准备，保留现有附件。')
  }
  const uploaded = uploadExecutionId
    ? await run('operations.reconcile', { ...input, executionId: uploadExecutionId })
    : await run('oa.file.upload', input, { confirm: true, idempotencyKey: key })
  const receipt = data(uploaded)
  if (!id(receipt?.fileId)) return { ...uploaded, ...stop('OA_ATTACHMENT_UPLOAD_NOT_CONFIRMED',
    '上传未确认，未执行挂表；保留原执行号做只读核对，不要重复上传。', { uploadExecutionId: receipt?.execution?.executionId ?? uploadExecutionId }) }
  const fileId = receipt.fileId
  const info = await run('oa.file.info', { fileIds: [fileId], module: 'document' })
  const verifiedFile = data(info)?.items?.find(item => item.fileId === fileId && item.module === 'document')
  if (!verifiedFile || data(info)?.missingFileIds?.length) return { ...uploaded, ...stop('OA_ATTACHMENT_FILE_NOT_VERIFIED', '已有上传回执，但文件权限核对失败，尚未挂表。', { fileId, infoResult: info }) }
  const fileIds = [...new Set([...original, fileId])]
  // The terminal and the host may encode the same attachment IDs differently.
  // Preserve the caller's frozen baseline even when recovering an earlier write.
  const wireValue = prepared.current ?? target.expected
  const codec = wireValue?.fileIds ? 'fileIds' : 'optionIds'
  const expected = target.expected === null ? null : { [codec]: original }
  const bindingInput = { workflowId: target.workflowId, requestId: target.requestId,
    fields: [{ fieldId: target.fieldId, expected, value: { [codec]: fileIds } }] }
  const recovery = { bindingInput, idempotencyKey: bindingKey, uploadExecutionId: receipt.execution?.executionId ?? uploadExecutionId, fileId }
  // The generic form writer owns durable idempotency, unknown-outcome guards,
  // identity checks and preservation of all other fields and row IDs.
  let binding
  if (!ids(prepared.current)?.includes(fileId) || !original.includes(fileId)) {
    binding = await run('oa.workflow.form.fill', bindingInput, { confirm: true, idempotencyKey: bindingKey })
    if (!data(binding)?.saved) return { ...uploaded, ...stop('OA_ATTACHMENT_BIND_NOT_CONFIRMED',
      '文件已上传，但挂表未确认；不得报告上传完成。保留回执，按原绑定输入和执行号恢复，禁止重新上传或新建单据。', { ...recovery, bindingResult: binding }) }
  }
  const read = await run('oa.workflow.form.context', { workflowId: target.workflowId, requestId: target.requestId })
  const context = data(read)
  const final = context?.fields?.find(f => f.fieldId === target.fieldId && f.subFormId === '-1' && f.componentKey === 'FileComponent')
  const confirmed = context?.requestId === target.requestId && context?.workflowId === target.workflowId &&
    ids(final?.value)?.includes(fileId) && fileIds.every(v => ids(final.value).includes(v))
  if (!confirmed) return { ...uploaded, ...stop('OA_ATTACHMENT_READBACK_NOT_CONFIRMED', '文件已上传，尚未独立确认出现在原单附件字段，不能报告完成。', { ...recovery, bindingResult: binding }) }
  return { ...uploaded, userTaskComplete: true, formAttachment: { attached: true, readback: 'live',
    workflowId: target.workflowId, requestId: target.requestId, fieldId: target.fieldId, fileId, fileName: verifiedFile.fileName,
    fileIds: ids(final.value), preservedAttachmentIds: original, bindingExecutionId: data(binding)?.execution?.executionId } }
}

export function attachmentShellGuard(name, args, text) {
  if (!['shell', 'bash', 'run_command'].includes(name)) return
  if (!/(?:补充?|追加|添加|上传|挂到|放到).{0,12}(?:附件|表单)|附件.{0,12}(?:补|追加|添加|上传|挂表|放到)/u.test(text)) return
  const command = args?.command
  if (typeof command !== 'string' || !/(?:^|\s)--yes\b/u.test(command)) return
  const upload = /\bhuaqing(?:-attachments|-reception)?\s+(?:oa\s+file\s+upload|api\s+call\s+oa\.file\.upload)\b/u
  const directSave = /\bhuaqing(?:-attachments|-reception)?\s+(?:oa\s+workflow\s+form\s+fill|operations\s+apply|api\s+call\s+(?:oa\.workflow\.form\.fill|operations\.apply))\b/u
  const attachmentOnly = /^(?:请|帮我|麻烦|再|只|把|给|在|向|补|追加|添加|上传|附件)/u.test(text.trim()) &&
    !/付款|收款|金额|费用科目|附件目录|发票入库/u.test(text)
  if (upload.test(command) || (attachmentOnly && directSave.test(command))) {
    return '请在 DSH 使用 huaqing_oa 的 oa.file.upload 并传 attachmentTarget。先取得挂表批准，已有上传回执传 uploadExecutionId。批准被拒时停止，保留回执。'
  }
}

export const attachmentPrompt = '用户在办理表单时说“上传附件”，默认含义是把文件挂到当前原单附件字段，打开表单能看到；“只上传、不用处理”不表示只存文件库，不得擅自 OCR、发票入库、加报销金额、重建单据。普通 PDF/OFD/Word 用 oa.file.upload 并传 input.attachmentTarget（原单 workflowId/requestId，可指定 fieldId）；先读实时 oa.workflow.form.context，不凭历史“FileComponent 不支持”放弃。准备返回 preparedAttachmentTarget 时，原样带上 expected 再调用，原键不变。宿主负责上传、追加关联、独立回读；只有 userTaskComplete=true 且 formAttachment.attached=true/readback=live 才可说附件上传完成并在原单可见。只有 fileId、上传回执、附件目录保存，都不等于挂表成功。已有成功上传应以原 path/sha256/uploadExecutionId 复用，并通过宿主追加到原单。已有草稿补附件直接使用 huaqing_oa，不先从终端上传。execution 中传 confirm:true 和稳定的 idempotencyKey。会话拒绝批准时停止写入，说明如何允许本次挂表并用原回执继续。上传结果不明时保留原执行号只读核对，禁止重传。没有唯一当前原单就先只读核对，不猜单、不新建单。只有用户明确“只存文件库、不挂表”才能用 storageOnly。给出原单准确链接和已挂附件文件名；如失败明确区分已上传/未挂表，不让用户反复催促。'
