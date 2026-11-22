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
    ['expense-complete', '92213d2510a136b5021860642a51e47cb5051ecb4e4ff247fe0e26e3fdab0e35', 'const patch = {', 'await ensureInvoicesAvailable(client, fresh.operator, input.invoices, input.targetRequestId);'],
    ['expense-workflow', 'ac29db835729dc8cdc9e55d14c3493911f20a0a29ab1ca6743a75ab8d7c65b28', "await tracker.step('workflow-link',", 'await ensureInvoicesAvailable(client, lockedOperator, desired.invoices, target);']
  ]) await patch('compat/oa-expense/' + file + '.js', sha, [checkImport, [seam, check + '\n                        ' + seam]])
  await patch('providers/oa/attachment-format.js', 'd12d7d8542affd27946579e1c47787b51f1ea343531f06e2b4c55b1a388f0260', [
    ["pdf: 'application/pdf',", "pdf: 'application/pdf', ofd: 'application/ofd',"],
    ['(pdf|docx?)', '(pdf|ofd|docx?)'],
    ['export function hasWordPackageSignature(bytes) {', `export function hasWordPackageSignature(bytes) { return hasZipParts(bytes, ['[Content_Types].xml', 'word/document.xml']); }
export function hasOfdPackageSignature(bytes) { return hasZipParts(bytes, ['OFD.xml']); }
function hasZipParts(bytes, parts) {`],
    ["const needed = new Set(['[Content_Types].xml', 'word/document.xml']);", 'const needed = new Set(parts);']
  ])
  await patch('providers/oa/attachments.js', '5dca6ec3076b8c7392537d99b6a693dab73c841e7ab500673042afc965b53cc8', [
    ['import { hasWordBinarySignature,', 'import { hasOfdPackageSignature, hasWordBinarySignature,'],
    ["document: 'PDF, DOC or DOCX attachments'", "document: 'PDF, OFD, DOC or DOCX attachments'"],
    ["inspect: 'PDF, DOC, DOCX, PNG or JPEG materials'", "inspect: 'PDF, OFD, DOC, DOCX, PNG or JPEG materials'"],
    ["const formats = { pdf: ['application/pdf'],", "const formats = { pdf: ['application/pdf', 'application/ofd'],"],
    ["const formatLabels = { pdf: 'PDF attachments'", "const formatLabels = { pdf: 'PDF or OFD invoice originals'"],
    ["    if (mediaType === 'application/pdf')", "    if (mediaType === 'application/ofd') return hasOfdPackageSignature(bytes);\n    if (mediaType === 'application/pdf')"],
    ["if (!file || file.type !== 'application/pdf')", "if (!file || !['application/pdf', 'application/ofd'].includes(file.type))"]
  ])
  await patch('providers/oa/transport.js', '4f6a599889504961e6416a21589921cd08119da9df505ec56babd71d4c3ff694', [
    ["fields.file.type !== 'application/pdf')", "!(fields.file.type === 'application/pdf' && /\\.pdf$/iu.test(fields.name) || fields.file.type === 'application/ofd' && /\\.ofd$/iu.test(fields.name)))"],
    ['/^(?:pdf|png|jpg|jpeg)$/iu.exec(fields.fileType)', '/^(?:pdf|ofd|png|jpg|jpeg)$/iu.exec(fields.fileType)']
  ])
  await patch('providers/oa/invoice-admission.js', '0462dfc8e710f58207d91bcd1c792b86229df5b6c958ec7e6cb0b79dda8632cf', [
    ["response, 'upload');", "response, file.type === 'application/ofd' ? 'upload-ofd' : 'upload');"],
    ["const raw = this.#raw(ack, 'upload');", "const expected = receipts.get(ack)?.kind === 'upload-ofd' ? 'ofd' : 'pdf';\n        const raw = this.#raw(ack, expected === 'ofd' ? 'upload-ofd' : 'upload');"],
    ["!exact(data.fileType, /^\\.?pdf$/iu)", "data.fileType.replace(/^\\./u, '').toLowerCase() !== expected"],
    ["fileType: 'pdf', ocrMap: data.ocrMap", "fileType: expected, ocrMap: data.ocrMap"]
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
  await patch('runtime/envelope.js', 'af83f5517d51a0a050b2fbaee9ccc7a9430335e5c2d9ecef0d37c64173d4d80b', [
    ['import { publicError,', 'import { readInvoicePreview, publicError,'],
    ['...(failure.hint ?', '...(readInvoicePreview(failure) ? { recognizedInvoice: readInvoicePreview(failure) } : {}), ...(failure.hint ?'],
    ['upstreamError: upstreamErrorSchema, details:', `recognizedInvoice: { type: 'object', additionalProperties: false, required: ['number', 'date', 'buyer', 'totalAmount'],
                properties: { number: { type: 'string' }, date: { type: 'string' }, buyer: { type: 'string' }, totalAmount: { type: 'string' } } },
            upstreamError: upstreamErrorSchema, details:`]
  ])
  await patch('compat/oa-expense/expense-invoice.js', 'dff03a55e27d5fa6b7c6d328143b80464cc907e73b2fb2d50aea3a6d31a212bd', [
    ['import { CliError }', 'import { CliError, retainInvoicePreview }'],
    ['catch { /* Keep conservative ownership and the original acknowledged IDs. */ }',
      `catch { /* Keep conservative ownership and the original acknowledged IDs. */ }
                    if (original && facts && failure instanceof RecoveryError && failure.summary.steps.some(step =>
                        step.stepId === 'invoice-preview' && step.status === 'succeeded' && step.objectId === hashWriteInput(facts)))
                        retainInvoicePreview(failure, facts);`],
    ["priorSummary = TrackedExecution.status(local, scope, { executionId: prior.executionId });",
      "priorSummary = TrackedExecution.status(local, scope, { executionId: prior.executionId });\n                if (original && action === 'direct' && prior.status === 'succeeded') action = 'reconcile';"],
    ['client.state.confirmInvoiceAdmissionResources(client.scope, prior.executionId, value.targetRequestId, infoId);',
      "if (prior.status !== 'succeeded') client.state.confirmInvoiceAdmissionResources(client.scope, prior.executionId, value.targetRequestId, infoId);"],
    ['sha256: materialSchema.properties.sha256 } };', 'sha256: materialSchema.properties.sha256, expected: invoiceMatchInputSchema, expectedNumber: invoiceMatchInputSchema.properties.number } };'],
    [",\n    if: { properties: { material: originalSchema } }, then: { properties: { expenseType: { const: 'home-travel' } }, required: ['expenseType'] }", ""],
    ['/\\.pdf$/iu.test(value.material.path)', '/\\.(?:pdf|ofd)$/iu.test(value.material.path)'],
    ['facts = provider.readPreviewFacts(preview);', `facts = provider.readPreviewFacts(preview);
                                if (value.material.expectedNumber && facts.number !== value.material.expectedNumber || value.material.expected && hashWriteInput(facts) !== hashWriteInput(value.material.expected)) {
                                    throw new CliError('OA_INVOICE_FACT_MISMATCH', 'OA recognition did not match the expected invoice number, date, buyer and amount.', { exitCode: 6 });
                                }`]
  ])
}
