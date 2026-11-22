import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const upstreamHash = 'cc5d41d932d77865f39a7ef9218a64b25710c1e8f32add10e667fa0cc10fb8ea'
export const draftFillResourceHash = '1d5a0e501d9f91f37cbefb61083797481cc30103dac2dceb7bab7d7c17626818'
const hash = value => createHash('sha256').update(value).digest('hex')
/** dev.60 compatibility seam; immutable upstream archive is never edited/repacked.
 * A draft text save temporarily reserves the form while preserving an uncertain
 * invoice-admission reservation. It cannot transfer an uncertain form/link write.
 */
export async function prepareDraftFillCompatibility(root) {
  const file = join(root, 'dist/providers/oa/resource-state.js')
  let source = await readFile(file, 'utf8')
  if (hash(source) === draftFillResourceHash) return
  if (hash(source) !== upstreamHash) throw new Error('Draft-fill compatibility requires the exact pinned dev.60 resource contract.')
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
            steps.every(step => /^invoice-(?:upload|save)(?:\\.receipt\\.[0-9]+)?$/u.test(step.stepId));
    }
    transferableExpenseResource(row) {`)
  replace("phase = CASE WHEN previous_execution_id IN (SELECT id FROM execution WHERE operation = 'oa.expense.invoice.save') THEN 'reserved' ELSE 'linked' END", "phase = CASE WHEN previous_execution_id IN (SELECT id FROM execution WHERE operation = 'oa.expense.invoice.save' AND status = 'uncertain') THEN 'uncertain' WHEN previous_execution_id IN (SELECT id FROM execution WHERE operation = 'oa.expense.invoice.save') THEN 'reserved' ELSE 'linked' END")
  if (hash(source) !== draftFillResourceHash) throw new Error('Draft-fill compatibility output changed.')
  await writeFile(file, source)
}
