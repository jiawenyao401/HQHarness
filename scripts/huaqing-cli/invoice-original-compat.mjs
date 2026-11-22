import { createHash } from 'node:crypto'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function prepareInvoiceOriginalCompatibility(root) {
  async function patch(path, expected, edits) {
    const file = join(root, 'dist', path)
    let source = await readFile(file, 'utf8')
    if (createHash('sha256').update(source).digest('hex') !== expected) throw Error('Invoice original protocol requires pinned source: ' + path)
    for (const [before, after] of edits) {
      if (source.split(before).length !== 2) throw Error('Invoice original protocol seam changed: ' + path)
      source = source.replace(before, after)
    }
    await writeFile(file, '// hqharness-invoice-original-v1\n' + source)
  }
  await copyFile(new URL('./live-invoice-forms.mjs', import.meta.url), join(root, 'dist/compat/oa-expense/live-invoice-forms.js'))
  // Keep active and unresolved claims across processes. A completed execution
  // ceases to own invoices in the transaction which records its outcome.
  await patch('runtime/state.js', '66910307fb7a40fb1026e5f384a9f52abfa9b6b710177595b626e739b8e37f4c', [
    ['initialize(db, readOnly);', `initialize(db, readOnly);
                if (!readOnly) db.prepare(\`DELETE FROM expense_resource_claim AS claim WHERE kind='invoice' AND EXISTS
                  (SELECT 1 FROM execution e WHERE e.id=claim.execution_id AND (e.status='succeeded' OR
                    (e.status='uncertain' AND e.operation='oa.expense.invoice.save' AND e.error_code='OA_EXPENSE_RESOURCE_CONFLICT'
                     AND claim.phase='uncertain' AND EXISTS (SELECT 1 FROM step WHERE execution_id=e.id AND step_id='invoice-preview' AND status='succeeded')
                     AND NOT EXISTS (SELECT 1 FROM step WHERE execution_id=e.id AND (step_id LIKE 'invoice-save%' OR step_id='invoice-reuse')))))\`).run();`],
    ['outcome.errorCode ?? null, now, claim.executionId);', `outcome.errorCode ?? null, now, claim.executionId);
            if (outcome.status === 'succeeded') this.db.prepare("DELETE FROM expense_resource_claim WHERE kind='invoice' AND execution_id=?").run(claim.executionId);`]
  ])
  const checkImport = ["import { CliError }", "import { ensureInvoicesAvailable } from './live-invoice-forms.js';\nimport { CliError }"]
  await patch('compat/oa-expense/expense-invoice-verify.js', '1c31251c968e902ed55c61eccda386ff51097078ef491663bb918a9bbe145b8e', [checkImport,
    ['claimedHere = true;', 'claimedHere = true;\n                        await ensureInvoicesAvailable(client, fresh.operator, [value.invoice], value.targetRequestId);']
  ])
  for (const [file, sha, seam, check] of [
    ['expense-invoice-link', '4bb5fc85c523e4589134717e224706dc312ae87569c9bb8d39178f27ae8b72d7', 'authentic = fresh.guard.allAuthentic;', 'await ensureInvoicesAvailable(client, fresh.operator, input.invoices, input.targetRequestId);'],
    ['expense-complete', '052a3ea39d925f44be8c97f7b2d43d2280c44c2f1e1d864ae712c94b1c440766', 'const patch = {', 'await ensureInvoicesAvailable(client, fresh.operator, input.invoices, input.targetRequestId);'],
    ['expense-workflow', 'fc572487f5c729ef210fa467334c6dba1849db49d34add4f1dd8153a346f677c', "await tracker.step('workflow-link',", 'await ensureInvoicesAvailable(client, lockedOperator, desired.invoices, target);']
  ]) await patch('compat/oa-expense/' + file + '.js', sha, [checkImport, [seam, check + '\n                        ' + seam]])
  // dev.70 handles original OFDs natively. The desktop also accepts them as
  // supporting documents (for example an itinerary) on the regular attachment path.
  await patch('providers/oa/attachment-format.js', '6545d33bffb8e24418c5dbb447995c3bc1bbb3c8bb3dbc8a0e72ea659d1b9d4a', [
    ["pdf: 'application/pdf',", "pdf: 'application/pdf', ofd: 'application/ofd',"],
    ['(pdf|docx?)', '(pdf|ofd|docx?)']
  ])
  await patch('providers/oa/attachments.js', '5bf1910761e4c8c00092d3fbb54c61ff8881487f10c85e582b3c1a0b1bd73dff', [
    ["document: 'PDF, DOC or DOCX attachments'", "document: 'PDF, OFD, DOC or DOCX attachments'"],
    ['[...documents, oaInvoiceMediaTypes.ofd,', '[...documents,']
  ])
  // A validated OCR preview can survive a later admission failure without
  // exposing the raw response or converting an uncertain write into success.
  await patch('runtime/errors.js', 'ad7114023940efe66058bbf1da63ed4b68acd2ddd49eccd590645ba9da58c8d1', [
    ['const upstreamErrors = new WeakMap();', `const upstreamErrors = new WeakMap();
const invoicePreviews = new WeakMap();
export function retainInvoicePreview(error, { number, date, buyer, totalAmount }) {
    invoicePreviews.set(error, Object.freeze({ number, date, buyer, totalAmount }));
}
export function readInvoicePreview(error) { return invoicePreviews.get(error); }`]
  ])
  await patch('runtime/envelope.js', '8d4adb7dd590fb1a305764c93a15ef8b9fbfc566eff4f66cfd2915718e990ab1', [
    ['import { publicError,', 'import { readInvoicePreview, publicError,'],
    ['...(hint ?', '...(readInvoicePreview(failure) ? { recognizedInvoice: readInvoicePreview(failure) } : {}), ...(hint ?'],
    ['upstreamError: upstreamErrorSchema, details:', `recognizedInvoice: { type: 'object', additionalProperties: false, required: ['number', 'date', 'buyer', 'totalAmount'],
                properties: { number: { type: 'string' }, date: { type: 'string' }, buyer: { type: 'string' }, totalAmount: { type: 'string' } } },
            upstreamError: upstreamErrorSchema, details:`]
  ])
  await patch('compat/oa-expense/expense-invoice.js', '5ecc80eacf89738848e6ec32d5eae974ccaa32e5b312dd06c704292d8df44b9b', [
    ['import { CliError }', 'import { CliError, retainInvoicePreview }'],
    ['catch { /* Keep conservative ownership and the original acknowledged IDs. */ }',
      `catch { /* Keep conservative ownership and the original acknowledged IDs. */ }
                    if (original && facts && failure instanceof RecoveryError && failure.summary.steps.some(step =>
                        step.stepId === 'invoice-preview' && step.status === 'succeeded' && step.objectId === hashWriteInput(facts)))
                        retainInvoicePreview(failure, facts);`],
    ["if ('source' in value.material)\n        return hashWriteInput({ contract: value.expenseType ?",
      "if ('source' in value.material && legacy) return hashWriteInput({ contract: 'home-invoice-personal-file-ocr-v1', protocolHash: invoiceAdmissionProtocolHash, sourceFlag: 13, value, file: { path, name, byteLength, sha256 }, target, fingerprint });\n    if ('source' in value.material)\n        return hashWriteInput({ contract: value.expenseType ?"],
    ['let prior, priorSummary;', 'let prior, priorSummary, legacyOriginal = false;'],
    ['if (!legacy && prior.inputHash', "legacyOriginal = original && legacy;\n                if (!legacy && prior.inputHash"],
    ['operator, requireEditable = true)', 'operator, requireEditable = true, legacyOriginal = false)'],
    ["oaInvoiceExtension(value.material.path) === 'ofd' ? ofdAdmissionProtocolHash", "!legacyOriginal && oaInvoiceExtension(value.material.path) === 'ofd' ? ofdAdmissionProtocolHash"],
    ['targetProof(client, value, operator, !previouslyVerified)', 'targetProof(client, value, operator, !previouslyVerified, legacyOriginal)'],
    ["priorSummary = TrackedExecution.status(local, scope, { executionId: prior.executionId });",
      "priorSummary = TrackedExecution.status(local, scope, { executionId: prior.executionId });\n                if (original && action === 'direct' && prior.status === 'succeeded') action = 'reconcile';"],
    ['client.state.confirmInvoiceAdmissionResources(client.scope, prior.executionId, value.targetRequestId, infoId);',
      "if (prior.status !== 'succeeded') client.state.confirmInvoiceAdmissionResources(client.scope, prior.executionId, value.targetRequestId, infoId);"],
    ['sha256: materialSchema.properties.sha256 } };', 'sha256: materialSchema.properties.sha256, expected: invoiceMatchInputSchema, expectedNumber: invoiceMatchInputSchema.properties.number } };'],
    // Both reimbursement templates accept original PDFs as well as OFDs.
    ["    if: { properties: { material: originalSchema } }, then: { anyOf: [\n            { properties: { expenseType: { const: 'home-travel' } }, required: ['expenseType'] },\n            { properties: { material: { type: 'object', properties: { path: { type: 'string', pattern: '\\\\.[oO][fF][dD](?![\\\\s\\\\S])' } } } } },\n        ] },", ""],
    ['facts = provider.readPreviewFacts(preview);', `facts = provider.readPreviewFacts(preview);
                                if (value.material.expectedNumber && facts.number !== value.material.expectedNumber || value.material.expected && hashWriteInput(facts) !== hashWriteInput(value.material.expected)) {
                                    throw new CliError('OA_INVOICE_FACT_MISMATCH', 'OA recognition did not match the expected invoice number, date, buyer and amount.', { exitCode: 6 });
                                }`]
  ])
}
