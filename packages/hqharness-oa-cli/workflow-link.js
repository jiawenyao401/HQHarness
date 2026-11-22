const requestIdPattern = /^[1-9][0-9]{0,127}$/u
const exactId = value => typeof value === 'string' && value.trim() === value && requestIdPattern.test(value)

/** Build the verified Weaver E10 form route from the selected OA API mount.
 * Request IDs stay strings; no credential or transient list-page parameters travel in the URL.
 * @param {string} apiBaseUrl - OA connection's /papi/openapi URL.
 * @param {string} requestId - Exact business request ID, never the transport trace ID.
 * @returns {string | null} Browser form URL, or null for an unsupported API mount.
 */
export function workflowFormUrl(apiBaseUrl, requestId) {
  if (typeof apiBaseUrl !== 'string' || !exactId(requestId)) return null
  try {
    const url = new URL(apiBaseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
    const path = url.pathname.replace(/\/$/u, '')
    if (!path.endsWith('/papi/openapi')) return null
    url.pathname = `${path.slice(0, -'/papi/openapi'.length)}/sp/workflow/flowpage/view/${requestId}`
    url.searchParams.set('requestId', requestId)
    return url.href
  } catch { return null }
}

/** Attach presentation metadata without changing a CLI envelope or any write outcome.
 * The configuration lookup is offline. If it fails after a save, keep the save successful:
 * a missing link must never encourage replaying a business write.
 * @param {object} result - Borrowed CLI process result.
 * @param {object} options
 * @param {string} options.operation - Executed OA operation.
 * @param {string} options.profile - Explicit selected OA profile.
 * @param {() => Promise<object>} options.readProfile - Read-only profile.show call.
 * @returns {Promise<object>} Original result, optionally with workflowLink metadata.
 */
export async function withWorkflowLink(result, { operation, profile, readProfile }) {
  const data = result?.envelope?.data
  if (!/^oa\.(?:workflow|expense)\./u.test(operation) || result?.issue != null ||
      result?.envelope?.ok !== true || data?.dryRun === true) return result
  const ids = [data?.requestId, data?.targetRequestId].filter(value => value != null)
  if (ids.length === 0 || ids.some(value => !exactId(value)) || new Set(ids).size !== 1) return result
  const requestId = ids[0]
  let url = null
  try {
    const response = await readProfile()
    const settings = response?.envelope?.data
    const connection = settings?.connections?.oa?.config
    if (response?.issue == null && response?.envelope?.ok === true && settings?.name === profile && connection?.provider === 'oa') {
      url = workflowFormUrl(connection.baseUrl, requestId)
    }
  } catch { /* The authoritative operation result remains usable even if link lookup fails. */ }
  // Put ready-to-copy Markdown before potentially large form data so truncation keeps it.
  return { workflowLink: url
    ? { requestId, profile, url, markdown: `[打开表单](${url})`, label: '打开表单', source: 'oa-profile-weaver-e10' }
    : { requestId, profile, url: null, reason: 'OA_FORM_LINK_UNAVAILABLE' }, ...result }
}
