import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const upstreamHash = '9dc2b76bf41ca696cc2099124794f403a3f1d47c1d75dd3f2c5c8f9b07e42ea6'
const originalAdmissionHash = '6ff4e897b8c68e039cac15afe760850430d8080f613ca5d8ebf8e73de3e9d0e9'
export const draftFillResourceHash = '5ab367a70bfff3300ba84cc43dff0f8783019b3cb940e43e0fb3cf686a9acbc1'
const hash = value => createHash('sha256').update(value).digest('hex')
/** dev.70 compatibility seam; immutable upstream archive is never edited/repacked.
 * A draft text save temporarily reserves the form while preserving an uncertain
 * invoice-admission reservation. It cannot transfer an uncertain form/link write.
 */
export async function prepareDraftFillCompatibility(root) {
  const file = join(root, 'dist/providers/oa/resource-state.js')
  let source = await readFile(file, 'utf8')
  if (hash(source) === draftFillResourceHash) return
  if (hash(source) === originalAdmissionHash) {
    const updated = source.replace('steps.every(step => /^invoice-(?:upload|save)', "steps.every(step => step.stepId === 'invoice-preview' && step.status === 'succeeded' || /^invoice-(?:upload|original-upload|save)")
    if (hash(updated) !== draftFillResourceHash) throw new Error('Original invoice step compatibility mismatch.')
    return writeFile(file, updated)
  }
  if (hash(source) !== upstreamHash) throw new Error('Draft-fill compatibility requires the exact pinned dev.70 resource contract.')
  const replace = (before, after) => {
    if (source.split(before).length !== 2) throw new Error('Draft-fill compatibility seam changed upstream.')
    source = source.replace(before, after)
  }
  replace("const targetOnlyPatches = new Set([", "const targetOnlyPatches = new Set(['oa.expense.draft.fill', ")
  replace('!this.transferableExpenseResource(row) ||', `!(this.transferableExpenseResource(row) ||
                        execution.operation === 'oa.expense.draft.fill' && resource.kind === 'target' && this.independentInvoiceAdmission(row)) ||`)
  replace('    transferableExpenseResource(row) {', `    // hqharness-draft-fill-v1: admission changes invoice storage only, never form data.
    independentInvoiceAdmission(row) {
        if (row.kind !== 'target' || row.phase !== 'uncertain') return false;
        const owner = this.expenseExecution(row.executionId), steps = this.getSteps(row.executionId);
        return owner.operation === 'oa.expense.invoice.save' && owner.status === 'uncertain' && steps.length > 0 &&
            steps.some(step => step.stepId === 'invoice-save' && step.status === 'uncertain') &&
            steps.every(step => step.stepId === 'invoice-preview' && step.status === 'succeeded' || /^invoice-(?:upload|original-upload|save)(?:\\.receipt\\.[0-9]+)?$/u.test(step.stepId));
    }
    transferableExpenseResource(row) {`)
  replace("phase = CASE WHEN previous_execution_id IN (SELECT id FROM execution WHERE operation = 'oa.expense.invoice.save') THEN 'reserved'", "phase = CASE WHEN previous_execution_id IN (SELECT id FROM execution WHERE operation = 'oa.expense.invoice.save' AND status = 'uncertain') THEN 'uncertain' WHEN previous_execution_id IN (SELECT id FROM execution WHERE operation = 'oa.expense.invoice.save') THEN 'reserved'")
  if (hash(source) !== draftFillResourceHash) throw new Error('Draft-fill compatibility output changed.')
  await writeFile(file, source)
}
