const invoiceOperation = op => typeof op === 'string' && /^(?:oa\.invoice\.|oa\.expense\.invoice\.|oa\.expense\.complete$)/u.test(op)
const statusOperations = new Set(['operations.status', 'operations.apply', 'operations.reconcile'])
const exactId = value => typeof value === 'string' && /^[1-9][0-9]{0,127}$/u.test(value)
const ticketNumber = value => typeof value === 'string' && /^[0-9]{20}$/u.test(value)
const terminal = '直接在最终回复给出已保存草稿链接和待关联发票。不要等待执行锁，也不要重试、换入口或继续查询发票。'

export function createTravelInvoiceFinish() {
  const turns = new WeakMap()
  const get = (session, turn) => {
    if (!session || turn == null) return undefined
    const prior = turns.get(session)
    if (prior?.turn === turn) return prior
    const next = { turn, profiles: new Map() }
    turns.set(session, next)
    return next
  }
  const profileState = (session, turn, profile) => {
    const state = get(session, turn)
    if (!state) return undefined
    if (!state.profiles.has(profile)) state.profiles.set(profile, {})
    return state.profiles.get(profile)
  }
  const label = draft => draft ? { workflowLink: draft.workflowLink, targetRequestId: draft.targetRequestId, pendingInvoices: draft.pendingInvoices } : {}
  const stop = (code, draft, conflict) => ({
    ...label(draft), finalResponseRequired: Boolean(draft?.saved), ...(conflict ? { conflictCheck: conflict } : {}),
    error: { code, retryable: false, message: draft?.saved ? terminal : '停止发票操作，不等锁、不重试；仍可保存和回读已知的草稿字段，最后集中说明。' }
  })
  return {
    linkAfterSave(session, turn, profile, task) {
      const state = profileState(session, turn, profile)
      if (!state || state.conflict) return undefined
      return state.link ??= task()
    },
    uploadBeforeSave(session, turn, profile, input, originals, upload) {
      const state = profileState(session, turn, profile)
      if (!state) return undefined
      if (state.uploads) {
        if (state.uploadTarget !== input.targetRequestId) return { status: 'target-changed', attempted: [], notAttempted: originals.map(file => file.number ?? file.sha256) }
        return state.uploads
      }
      if (state.conflict) return { status: 'blocked-by-earlier-conflict', attempted: [], notAttempted: originals.map(file => file.number) }
      if (!originals.length) return { status: 'no-verified-originals', attempted: [], notAttempted: input.invoices.map(ticket => ticket.number) }
      state.uploadTarget = input.targetRequestId
      state.uploads = (async () => {
        const attempted = [], deadline = Date.now() + 290_000
        const seen = new Set()
        let originalsOnly = false
        for (const item of originals) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) break
          if (seen.has(item.sha256)) continue
          seen.add(item.sha256)
          let result
          try { result = await upload(item, remaining, originalsOnly) } catch (error) {
            result = { envelope: { error: { code: error?.code ?? 'HUAQING_OA_INVOICE_UPLOAD_NOT_CONFIRMED' } } }
          }
          const data = result?.envelope?.data
          const reused = result?.matchedExisting === true && result.envelope.ok && data?.status === 'matched' && exactId(data.infoId)
          const admitted = reused || (result?.envelope?.ok === true && data?.invoiceSaved === true && exactId(data.infoId) &&
            ['live', 'cached'].includes(data.readback))
          const uploaded = admitted || result?.envelope?.ok === true && typeof data?.fileId === 'string' && Boolean(data.fileId) &&
            ['acknowledged', 'cached', 'local-receipt'].includes(data.readback)
          const uploadStep = (data?.steps ?? data?.execution?.steps)?.find(step => step.stepId === 'invoice-original-upload' && step.status === 'succeeded')
          const fileId = uploadStep?.objectId ?? data?.fileId
          const executionId = data?.executionId ?? data?.execution?.executionId
          const fileReceived = Boolean(fileId)
          const facts = uploaded ? data?.facts : result?.envelope?.error?.recognizedInvoice
          const number = facts?.number ?? item.number
          attempted.push({ ...(number ? { number } : {}), ...(!item.number ? { sha256: item.sha256 } : {}), status: admitted ? 'entity-confirmed' : uploaded ? 'receipt-returned' : fileReceived ? 'file-received-not-linked' : 'upload-not-confirmed',
            ...(fileReceived ? { fileId, ...(executionId ? { executionId } : {}) } : {}),
            ...(reused ? { source: 'existing-unused-entity' } : {}),
            ...(admitted ? { infoId: data.infoId } : {}), ...(facts ? { facts } : {}),
            ...(uploaded ? {} : { reason: data?.failureCode ?? result?.envelope?.error?.code ?? 'HUAQING_OA_INVOICE_UPLOAD_NOT_CONFIRMED' }) })
          if (!uploaded) {
            const reason = data?.failureCode ?? result?.envelope?.error?.code ?? ''
            if (result?.issue?.kind === 'aborted' || /APPROVAL|DENIED|FORBIDDEN|AUTH|LOGIN|TARGET_INVALID|CONTEXT_CHANGED/u.test(reason)) break
            // After an uncertain admission or reservation, remaining distinct files
            // may only use the original-upload endpoint; never retry the failed file.
            if (!['OA_ATTACHMENT_FORMAT_INVALID', 'OA_INVOICE_FACT_MISMATCH'].includes(reason)) originalsOnly = true
          }
        }
        return { status: attempted.length === originals.length && attempted.every(item => ['receipt-returned', 'entity-confirmed'].includes(item.status)) ? 'receipts-returned' : 'stopped',
          attempted, notAttempted: [...new Set([...input.invoices.map(ticket => ticket.number), ...originals.map(file => file.number ?? file.sha256)])].filter(key => !attempted.some(item => item.number === key || item.sha256 === key)) }
      })()
      return state.uploads
    },
    block(session, turn, profile, operation, input) {
      const state = profileState(session, turn, profile)
      if (!state) return undefined
      const draft = state.draft?.saved ? state.draft : undefined
      if (state.conflict && state.conflictTarget === input?.targetRequestId && operation === 'oa.expense.inspect') {
        // Reuse the one authoritative snapshot for draft revision selection.
        if (!draft && state.conflictSnapshot?.envelope?.ok) return state.conflictSnapshot
        if (draft || state.conflict.operation === 'oa.expense.inspect') return stop('HUAQING_OA_INVOICE_CONFLICT_STOP', draft, state.conflict)
      }
      if (state.conflict && (invoiceOperation(operation) || statusOperations.has(operation))) {
        return stop('HUAQING_OA_INVOICE_CONFLICT_STOP', draft, state.conflict)
      }
      if (state.uploads && !draft && input?.expenseType !== 'home-travel' && invoiceOperation(operation)) {
        return stop('HUAQING_OA_INVOICE_UPLOAD_ALREADY_HANDLED', undefined)
      }
      if (draft && input?.expenseType !== 'home-travel' && invoiceOperation(operation) &&
          (!input?.targetRequestId || input.targetRequestId === draft.targetRequestId)) {
        return stop('HUAQING_OA_INVOICE_APPEND_BLOCKED', draft)
      }
    },
    blocksShell(session, turn) {
      return [...(get(session, turn)?.profiles.values() ?? [])].some(state => state.conflict || state.draft?.saved)
    },
    async observe({session, turn, profile, operation, input, result, readOnce}) {
      const state = profileState(session, turn, profile)
      const envelope = result?.envelope
      if (!state || !envelope) return result
      const data = envelope.data
      if (operation === 'oa.expense.draft' && envelope.ok && data?.draftSaved && exactId(data.requestId)) {
        state.draft = { targetRequestId: data.requestId, workflowLink: result.workflowLink }
      }
      if (operation === 'oa.expense.draft.fill' && ['perInvoice', 'perSegment', 'invoiceFacts'].includes(input.rowMode) && envelope.ok && data?.draftFieldsSaved &&
          ['live', 'cached'].includes(data.readback) && exactId(data.targetRequestId)) {
        const linkedNumbers = new Set(result.invoiceAssociation?.linkedNumbers ?? [])
        const draft = { saved: true, targetRequestId: data.targetRequestId, workflowLink: result.workflowLink,
          pendingInvoices: input.invoices.filter(ticket => ticketNumber(ticket.number) && !linkedNumbers.has(ticket.number)).map(ticket => ({ number: ticket.number, date: ticket.date, amount: ticket.totalAmount })) }
        state.draft = draft
        const attempts = result.invoiceUploads?.attempted ?? []
        const invoiceCounts = {
          expected: input.invoices.length,
          originalsWithReceipts: attempts.filter(a => a.source !== 'existing-unused-entity' &&
            ['entity-confirmed', 'receipt-returned', 'file-received-not-linked'].includes(a.status)).length,
          entitiesConfirmed: attempts.filter(a => a.status === 'entity-confirmed').length,
          linkedOnForm: result.invoiceAssociation?.readback === 'live' ? linkedNumbers.size : 0
        }
        return { ...label(draft), invoiceCounts, finalResponseRequired: true, nextAction: draft.pendingInvoices.length ? terminal : '最终回复给出草稿链接和 OA 明细中已回读的发票关联数，不提交审批。',
          ...(state.conflict ? { conflictCheck: state.conflict } : {}), ...result }
      }
      if (invoiceOperation(operation) && envelope.error?.code === 'OA_EXPENSE_RESOURCE_CONFLICT') {
        if (!state.conflict) {
          // Set the stop flag before reading, so concurrent calls cannot check twice.
          const conflict = state.conflict = { state: 'not-confirmed' }
          const targetRequestId = state.conflictTarget = input.targetRequestId ?? state.draft?.targetRequestId
          const executionId = envelope.error.details?.executionId ?? data?.executionId
          const selector = typeof executionId === 'string' && executionId ? ['operations.status', { executionId }]
            : exactId(targetRequestId) ? ['oa.expense.inspect', { targetRequestId, ...(input.expenseType === 'home-travel' ? { expenseType: 'home-travel' } : {}) }] : undefined
          if (selector) {
            conflict.operation = selector[0]
            try {
              const observed = await readOnce(...selector)
              const proof = observed?.envelope?.data
              if (observed?.envelope?.ok) {
                conflict.state = 'read'
                if (selector[0] === 'oa.expense.inspect') state.conflictSnapshot = observed
                if (Array.isArray(proof?.referencedInvoiceIds)) conflict.linkedCount = proof.referencedInvoiceIds.length
                if (typeof proof?.status === 'string') conflict.executionStatus = proof.status
              }
            } catch { /* One attempt. A failure never authorizes a repeat or a write. */ }
          }
        }
        const draft = state.draft
        return { ...result, ...stop('HUAQING_OA_INVOICE_CONFLICT_STOP', draft, state.conflict) }
      }
      return result
    }
  }
}
