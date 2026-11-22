import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { draftFillOperation } from './draft-fill-schema.js'
import { createDraftFill } from './draft-fill.js'
import { invoiceLocation, createInvoiceLocation } from './invoice-location.js'
import { workflowPlanOperation } from './workflow-plan-schema.js'

// Explicit compatibility adapter to the immutable dev.60 registry. The catalog
// and executor must be composed before CLI startup; no upstream handler is replaced.
try {
  const root = process.env.HUAQING_DESKTOP_CLI_ROOT
  if (!root || !isAbsolute(root)) throw new Error('Missing installation root')
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const state = await readFile(join(root, 'dist/providers/oa/resource-state.js'), 'utf8')
  if (manifest.version !== '0.1.0-dev.60' || createHash('sha256').update(state).digest('hex') !== '1d5a0e501d9f91f37cbefb61083797481cc30103dac2dceb7bab7d7c17626818') throw new Error('Incompatible CLI')
  const load = file => import(pathToFileURL(join(root, 'dist', file)).href)
  const [{ legacyExpenseOperations, legacyExpenseReadHandlers }, { oaWriteHandlers, oaWriteOperations }, extension] = await Promise.all([
    load('compat/oa-expense/registry.js'), load('compat/oa-expense/write-operations.js'), createDraftFill(root)
  ])
  if (legacyExpenseOperations.some(operation => operation.id === draftFillOperation.id) || oaWriteHandlers[draftFillOperation.id]) throw new Error('Duplicate operation')
  legacyExpenseOperations.push(draftFillOperation)
  oaWriteHandlers[draftFillOperation.id] = extension.run
  oaWriteOperations.push(draftFillOperation.id)
  const workflowPolicy = await load('providers/oa/desktop-workflow-policy.js')
  legacyExpenseOperations.push(workflowPlanOperation)
  legacyExpenseReadHandlers[workflowPlanOperation.id] = workflowPolicy.plan
  legacyExpenseOperations.push(invoiceLocation)
  legacyExpenseReadHandlers[invoiceLocation.id] = createInvoiceLocation(load)
  await load('cli.js')
} catch {
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, operation: process.argv[4] ?? 'api.call', data: null,
    error: { code: 'HUAQING_OA_EXTENSION_UNAVAILABLE', message: 'The installed OA draft adapter is incomplete or incompatible. Rebuild the matching Desktop resources.', retryable: false },
    meta: { requestId: randomUUID(), status: 'failed' }, warnings: [] }) + '\n')
  process.exitCode = 6
}
