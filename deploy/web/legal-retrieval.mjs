import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { createHash, timingSafeEqual } from 'node:crypto'

const dataset = '26f85aba859911f1a4d14382ba2d3acd'
const sourceFields = [
  'content', 'content_with_weight', 'document_id', 'chunk_id', 'id', 'document_name',
  'docnm_kwd', 'document_keyword', 'doc_name', 'similarity', 'page_num', 'page_number'
]
const digest = value => createHash('sha256').update(value).digest()
function secret(path) {
  const value = readFileSync(path, 'utf8').trim()
  if (!value || /[\r\n]/u.test(value)) throw new Error('Invalid retrieval credential')
  return value
}
const credential = digest('Bearer ' + secret('/run/secrets/client-key'))
const upstream = secret('/run/secrets/knowledge-key')
const endpoint = new URL('/api/v1/retrieval', process.env.RAGFLOW_ORIGIN)
let pending = 0

const server = createServer(async (request, response) => {
  function reply(status, body) {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify(body))
  }
  if (request.method !== 'POST' || request.url !== '/api/v1/retrieval') return reply(404, { code: 404 })
  if (!timingSafeEqual(digest(request.headers.authorization || ''), credential)) return reply(401, { code: 401 })
  if (pending >= 4) return reply(429, { code: 429 })
  pending++
  try {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 16384) return reply(413, { code: 413 })
      chunks.push(chunk)
    }
    let input
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return reply(400, { code: 400 }) }
    if (!Array.isArray(input?.dataset_ids) || input.dataset_ids.length !== 1 || input.dataset_ids[0] !== dataset ||
        typeof input.question !== 'string' || !input.question.trim() || input.question.length > 2000) {
      return reply(400, { code: 400 })
    }
    const result = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(26000),
      headers: { Authorization: 'Bearer ' + upstream, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataset_ids: [dataset],
        question: input.question.trim(),
        page: 1,
        page_size: 8,
        top_k: 128,
        similarity_threshold: 0.25,
        vector_similarity_weight: 0.35,
        highlight: false,
        keyword: false,
        toc_enhance: false,
        use_kg: false
      })
    })
    if (!result.ok) return reply(502, { code: 502, message: '法律知识库检索失败' })
    const data = await result.json()
    if (data.code !== 0 || !Array.isArray(data.data?.chunks)) return reply(502, { code: 502, message: '法律知识库未返回检索结果' })
    const results = data.data.chunks.slice(0, 8).map(row =>
      Object.fromEntries(sourceFields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]))
    )
    reply(200, { code: 0, data: { chunks: results } })
  } catch {
    reply(502, { code: 502, message: '法律知识库暂时不可用' })
  } finally { pending-- }
})
server.requestTimeout = 30000
server.listen(Number(process.env.PORT || 3088), process.env.BIND_HOST || '0.0.0.0')
