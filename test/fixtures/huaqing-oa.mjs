import { once } from 'node:events'
import { realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'

const prefix = '/papi/openapi'
const paths = {
  authorize: ['GET', '/oauth2/authorize'],
  token: ['POST', '/oauth2/access_token'],
  org: ['POST', '/api/hrm/restful/queryOrg'],
  person: ['POST', '/api/hrm/restful/queryEmployee'],
  mine: ['POST', '/api/workflow/list/paService/v1/getMyWorkflowRequestList'],
  todo: ['POST', '/api/workflow/list/paService/v1/getToDoWorkflowRequestList'],
  detail: ['GET', '/api/fna/workflow/core/paService/v1/getWorkflowRequest'],
  fields: ['GET', '/workflow/v2/getFieldById'],
  save: ['POST', '/api/workflow/core/paService/v1/saveFormData'],
  creatable: ['POST', '/api/workflow/list/paService/v1/getCreateWorkflowList'],
  formInfo: ['POST', '/api/workflow/pathdef/openapi/getFormInfo'],
  create: ['POST', '/api/workflow/core/paService/v1/doCreateRequest'],
  invoiceOriginal: ['POST', '/api/inc/file/v1/uploadFileSpilit'],
  invoiceOcr: ['POST', '/api/inc/biz/v1/ocr'],
  invoiceSync: ['POST', '/api/inc/biz/v1/sync'],
  invoiceGet: ['POST', '/api/inc/biz/v1/get'],
  upload: ['POST', '/api/file/v2/common/upload']
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 64 * 1024) throw new Error('Fixture request exceeds body limit')
    chunks.push(chunk)
  }
  if (!size) return {}
  if (request.headers['content-type']?.startsWith('multipart/form-data;')) {
    const text = Buffer.concat(chunks).toString('utf8')
    return { access_token: /name="access_token"\r\n\r\n([^\r]+)/u.exec(text)?.[1], supportTxt: text.includes('filename="support.txt"') && text.includes('Content-Type: text/plain') &&
      text.includes('E10 ordinary support'), contentTypeOfd: text.includes('Content-Type: application/ofd'), nameOfd: /filename="[^"]+\.ofd"/u.test(text), userid: /name="userid"\r\n\r\n([^\r]+)/u.exec(text)?.[1], multipart: true }
  }
  // Preserve decimal OA identifiers above JavaScript's safe integer range.
  return JSON.parse(Buffer.concat(chunks).toString('utf8'), (_key, value, context) => (
    typeof value === 'number' ? context.source : value
  ))
}

export async function createHuaqingOaFixture(directory, travelDraft, dynamic) {
  const root = await realpath(directory)
  const configPath = join(root, 'config.json')
  const profile = 'oa-test'
  const operatorId = '9007199254740993123'
  const operatorName = 'Synthetic Employee'
  const requestId = '9007199254740993999'
  const corpId = 'SYNTHETIC_CORP'
  const appKey = 'SYNTHETIC_KEY'
  const appSecret = 'SYNTHETIC_SECRET'
  const code = 'SYNTHETIC_CODE'
  const access = 'SYNTHETIC_ACCESS'
  const appKeyPath = join(root, 'oa-test.key')
  const appSecretPath = join(root, 'oa-test.secret')
  const masterKeyPath = join(root, 'oa-test.master-key')
  const requests = []

  async function handle(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1')
    const body = await readBody(request)
    const route = Object.keys(paths).find(name => url.pathname === prefix + paths[name][1])
    const operator = route === 'person' ? body.ids?.[0] : body.userid ?? url.searchParams.get('userid')
    const send = (status, payload = { errcode: 1 }) => {
      requests.push({ route, path: url.pathname, method: request.method, operator: operator ?? null, status })
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(payload))
    }
    if (!route || request.method !== paths[route][0]) return send(404)
    if (route === 'authorize') {
      if (url.searchParams.get('corpid') !== corpId || url.searchParams.get('response_type') !== 'code') return send(401)
      return send(200, { errcode: 0, code })
    }
    if (route === 'token') {
      if (body.app_key !== appKey || body.app_secret !== appSecret || body.code !== code || body.grant_type !== 'authorization_code') return send(401)
      return send(200, { errcode: 0, accessToken: access, refreshToken: 'SYNTHETIC_REFRESH', expires_in: 7200 })
    }
    if (travelDraft?.invoiceGateway && route?.startsWith('invoice')) {
      const gateway = travelDraft.invoiceGateway
      const receipt = fields => ({ message: { errcode: 0 }, data: fields })
      const info = { id: gateway.infoId, number: gateway.number, modify_info: { del: '0' },
        comm_info: { pro: { date: gateway.date, sreim: '0', valid: '1' },
          price: { total: gateway.totalAmount, treim: '0.00', zreim: '0.00' }, buyer: { company: gateway.buyer } } }
      if (operator !== operatorId || (body.access_token ?? url.searchParams.get('access_token')) !== access) return send(401)
      if (route === 'invoiceOriginal') {
        if (!body.multipart || !body.contentTypeOfd || !body.nameOfd) return send(400)
        gateway.uploaded = (gateway.uploaded ?? 0) + 1
        return send(200, receipt({ id: 'synthetic-ofd-blob', fileType: 'ofd', ocrMap: 'synthetic-map' }))
      }
      if (route === 'invoiceOcr') {
        if (!gateway.uploaded || body.fileTypeStr !== 'ofd' || body.image_index !== 'synthetic-ofd-blob') return send(400)
        if (body.is_save === '0' && gateway.failSave) return send(200, receipt({ infos: [{ ret: { ret: '19' } }] }))
        if (body.is_save === '0') gateway.admitted = true
        return send(200, receipt({ infos: [{ ret: { ret: '0' }, info }] }))
      }
      if (route === 'invoiceSync') return send(200, receipt({ total: gateway.admitted ? 1 : 0, infos: gateway.admitted ? [info] : [] }))
      if (route === 'invoiceGet') return send(200, receipt({ infos: gateway.admitted ? [{ ret: { ret: '0' }, info }] : [] }))
    }
    if ((route === 'formInfo' ? body.access_token : url.searchParams.get('access_token')) !== access) return send(401)
    if (route === 'org' && dynamic?.organization) {
      const id = String(body.ids?.[0]); const row = dynamic.organization.find(x => x.id === id)
      return send(200, {message:{errcode:0}, data:{current:1,pageSize:2,total:row ? 1 : 0,data:row ? [row] : []}})
    }
    if (route === 'person') {
      const matched = operator === operatorId || body.nameLikeList?.includes(operatorName)
      const current = Number(body.current ?? 1)
      const rows = matched && current === 1 ? [{ id: operatorId, user_id: '99', username: operatorName, ...(dynamic?.organization ? { department: '61' } : {}) }] : []
      return send(200, { errcode: 0, data: { current, pageSize: Number(body.pageSize ?? 100), total: matched ? 1 : 0, data: rows } })
    }
    if (operator !== operatorId) return send(403)
    if (travelDraft && route === 'creatable') return send(200, { errcode: 0, data: Number(body.wfpCode) === 1
      ? [{ id: '17', workflowName: '差旅费报销', formId: travelDraft.formId, curAccountCreateAble: true }] : [] })
    if (travelDraft && route === 'formInfo') {
      const fields = Object.values(travelDraft.mapping).map(field => ({ id: field.fieldId, ...field,
        formId: travelDraft.formId, required: false, delete: false, fieldLabel: field.dataKey }))
      return send(200, { errcode: 0, mainFormList: [{ id: travelDraft.formId, module: 'workflow' }],
        mainFieldList: fields.filter(field => field.subFormId === '-1'),
        detailFieldList: fields.filter(field => field.subFormId !== '-1').map(field => ({ ...field, detail: true, detailTableId: field.subFormId })) })
    }
    if (travelDraft && route === 'upload' && body.multipart && body.supportTxt)
      return send(200, { errcode: 0, data: { fileid: 'TXT_SUPPORT', name: 'support.txt', extName: 'txt' } })
    if (travelDraft && route === 'upload' && body.multipart && body.contentTypeOfd && body.nameOfd)
      return send(200, { errcode: 0, data: { fileid: 'OFD_SUPPORT', name: 'support.ofd', extName: 'ofd' } })
    if (dynamic) {
      const workflows = dynamic.workflows
      if (route === 'upload') {
        if (!body.multipart) return send(400)
        dynamic.uploads ??= []
        const fileid = `SYNTHETIC_FILE_${dynamic.uploads.length + 1}`
        dynamic.uploads.push(fileid)
        return send(200, { errcode: 0, data: { fileid, name: 'support.pdf', extName: 'pdf' } })
      }
      if (route === 'creatable') return send(200, { errcode: 0, data: Number(body.wfpCode) === 1
        ? workflows.filter(flow => flow.visible !== false).map(flow => ({ id: flow.id, workflowName: flow.name, formId: flow.formId, curAccountCreateAble: true })) : [] })
      if (route === 'formInfo' || route === 'fields') {
        const flow = workflows.find(flow => route === 'formInfo' ? flow.id === body.workflowId : flow.formId === url.searchParams.get('id'))
        if (!flow) return send(404)
        if (route === 'fields') return send(200, { errcode: 0, formFields: flow.fields.filter(field => field.delete !== true) })
        return send(200, { errcode: 0, mainFormList: [{ id: flow.formId, name: flow.name, state: '启用', module: 'workflow' }],
          mainFieldList: flow.fields.filter(field => field.subFormId === '-1').map(field => ({ ...field, formId: flow.formId, fieldLabel: field.name })),
          detailFieldList: flow.fields.filter(field => field.subFormId !== '-1').map(field => ({ ...field, formId: flow.formId, fieldLabel: field.name, detail: true, detailTableId: field.subFormId })) })
      }
      if (route === 'create') {
        const flow = workflows.find(flow => flow.id === body.workflowId)
        if (!flow || body.isnextflow != 0 || body.formData.formId !== flow.formId) return send(400)
        const id = String(9007199254740994000n + BigInt(dynamic.creates.length))
        const draft = { id, flow, rows: body.formData.dataDetails.map(row => ({ ...row,
          subFormId: flow.fields.find(field => field.id === row.fieldId)?.subFormId ?? '-1', dataOptions: row.dataOptions ?? [] })), owner: operatorId }
        dynamic.creates.push(draft)
        return send(200, { errcode: 0, requestId: id })
      }
      if (route === 'save' || route === 'detail') {
        const id = route === 'save' ? body.requestId : url.searchParams.get('requestId')
        const draft = dynamic.creates.find(draft => draft.id === id)
        if (!draft) return send(404)
        if (route === 'save') {
          dynamic.saves.push(body)
          for (const update of body.formData.dataDetails) {
            const existing = draft.rows.find(row => row.fieldId === update.fieldId && String(row.dataIndex ?? '') === String(update.dataIndex ?? ''))
            if (existing) Object.assign(existing, update)
            else draft.rows.push({ ...update, subFormId: draft.flow.fields.find(f => f.id === update.fieldId)?.subFormId ?? '-1', dataOptions: update.dataOptions ?? [] })
          }
          return send(200, { errcode: 0 })
        }
        return send(200, { errcode: 0, data: {
          workflowBaseInfo: { requestId: draft.id, workflowId: draft.flow.id, userId: draft.owner, canEdit: draft.canEdit !== false, flowStatus: { desc: draft.status ?? '待提交' } },
          workflowRequestLogs: [], formData: { id: '501', formId: draft.flow.formId, module: 'workflow', dataDetails: dynamic.corruptReadback
            ? draft.rows.map(row => ({ ...row, content: 'Changed remotely' })) : draft.rows }
        } })
      }
    }
    if (route === 'fields' && travelDraft) return send(200, { errcode: 0, formFields: Object.values(travelDraft.mapping).map(field => ({
      id: field.fieldId, dataKey: field.dataKey, componentKey: field.componentKey, subFormId: field.subFormId, required: false, delete: false
    })) })
    if (route === 'save' && travelDraft) {
      if (body.requestId !== requestId || body.formData.formId !== travelDraft.formId) return send(400)
      travelDraft.saves.push(body.formData)
      for (const update of body.formData.dataDetails) {
        const field = Object.values(travelDraft.mapping).find(field => field.fieldId === update.fieldId)
        if (!field) return send(400)
        const old = travelDraft.rows.find(row => row.fieldId === update.fieldId && String(row.dataIndex ?? '') === String(update.dataIndex ?? ''))
        const row = { ...old, ...update, subFormId: field.subFormId,
          ...(update.dataIndex ? { dataIndex: Number(update.dataIndex), rowId: String(2000 + Number(update.dataIndex)) } : {}),
          content: update.content ?? null, dataOptions: update.dataOptions ?? [] }
        if (old) travelDraft.rows[travelDraft.rows.indexOf(old)] = row
        else travelDraft.rows.push(row)
        for (const blank of travelDraft.blankFields ?? []) {
          if (blank.subFormId === field.subFormId && update.dataIndex && !travelDraft.rows.some(row => row.fieldId === blank.fieldId && row.dataIndex === Number(update.dataIndex))) {
            travelDraft.rows.push({ fieldId: blank.fieldId, subFormId: blank.subFormId, dataIndex: Number(update.dataIndex), rowId: String(2000 + Number(update.dataIndex)), content: null, dataOptions: [] })
          }
        }
      }
      travelDraft.afterSave?.()
      return send(200, { errcode: 0 })
    }
    if (route === 'detail' && travelDraft?.historicalError && url.searchParams.get('requestId') === requestId) {
      return send(200, { errcode: travelDraft.historicalError })
    }
    if (route === 'detail' && travelDraft) return send(200, { errcode: 0, data: {
      workflowBaseInfo: { requestId: url.searchParams.get('requestId') === travelDraft.nextRequestId ? travelDraft.nextRequestId : requestId, workflowId: '17', userId: operatorId, flowStatus: { code: '6', desc: '待提交' }, canEdit: true },
      workflowRequestLogs: [], formData: { id: '501', formId: travelDraft.formId, module: 'workflow', dataDetails: travelDraft.rows }
    } })
    if (route === 'mine') return send(200, { errcode: 0, data: Number(body.pageNo) === 1 ? [{ requestid: requestId, workflowid: '17' }] : [] })
    if (route === 'todo') {
      const items = Number(body.pageNo ?? 1) === 1 ? [{ requestid: JSON.rawJSON(requestId), requestname: 'Synthetic expense draft', workflowid: 17 }] : []
      return send(200, { errcode: 0, data: items })
    }
    if (url.searchParams.get('requestId') !== requestId) return send(404)
    return send(200, { errcode: 0, data: { workflowBaseInfo: {
      requestId: JSON.rawJSON(requestId), workflowId: 17, requestName: 'Synthetic expense draft', flowStatus: { code: 0, desc: 'Draft' }
    } } })
  }

  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000 }, (request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500).end()
      else response.destroy()
    })
  })
  function close() {
    const stopped = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    server.closeAllConnections()
    return stopped
  }

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const config = {
      schemaVersion: 1,
      defaultProfile: profile,
      profiles: { [profile]: { connections: { oa: profile } } },
      connections: { [profile]: {
        provider: 'oa', environment: 'test', baseUrl: `http://127.0.0.1:${server.address().port}${prefix}`,
        tenantKey: 'synthetic-tenant', corpId, operatorId,
        appKeyRef: `file:${appKeyPath}`, appSecretRef: `file:${appSecretPath}`,
        ...(travelDraft ? { travelExpense: { workflowId: '17', formId: travelDraft.formId, bindingVerification: 'creatable-workflow' } } : {})
      } }
    }
    const privateFile = { flag: 'wx', mode: 0o600 }
    await writeFile(appKeyPath, appKey, privateFile)
    await writeFile(appSecretPath, appSecret, privateFile)
    await writeFile(masterKeyPath, Buffer.alloc(32, 119).toString('base64'), privateFile)
    await writeFile(configPath, JSON.stringify(config), privateFile)
    const env = {
      HUAQING_CONFIG_HOME: root,
      HUAQING_PROFILE: profile,
      HUAQING_STATE_HOME: join(root, 'state'),
      HUAQING_CREDENTIAL_STORE: 'encrypted-file',
      HUAQING_CREDENTIAL_MASTER_KEY: undefined,
      HUAQING_CREDENTIAL_MASTER_KEY_FILE: masterKeyPath
    }
    return { configPath, env, profile, operatorId, operatorName, requestId, requests, close }
  } catch (error) {
    await close()
    throw error
  }
}
