import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { workflowIdSchema } from '../../packages/hqharness-oa-cli/workflow-plan-schema.js'

const inputs = {
  'draft-execution.js': 'd1d50364de14e851456a3327fb5deca29d643a62bfd20d7acc8cd3192bb5df87',
  'workflow-draft.js': '8b0aa0ab5879130b1efd8cbb89b1265207bc6ee35abab407d915523432527476',
  'workflow-form-fill.js': 'c3478856b10e9c9d62123a06f64f89b4847e49fea11b0a43fadc4b3c92b078ab',
  'workflow-resolve-form.js': '4843001599b99d11a6bb9abd4a158b9223c673e48a68d2b69f2252b5d4fd04dc',
  'session.js': '755830d4b3c86a812f827ad055536e32afe3fdccfb17bb166e972686e733f247'
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const marker = '// hqharness-dynamic-workflow-v1\n'
const replace = (source, before, after) => {
  if (source.split(before).length !== 2) throw new Error('Dynamic workflow compatibility seam changed upstream.')
  return source.replace(before, after)
}

/** Pinned dev.60 adapter: change binding resolution, retain the existing
 * confirmation/idempotency/recovery/sparse-save/readback engines unchanged.
 * Vendor archives remain immutable; only staged build output is adapted.
 */
export async function prepareDynamicWorkflowCompatibility(root) {
  const folder = join(root, 'dist/providers/oa')
  const prepared = new Map()
  for (const [name, expected] of Object.entries(inputs)) {
    const source = await readFile(join(folder, name), 'utf8')
    if (hash(source) !== expected) throw new Error('Dynamic workflow compatibility requires the exact pinned dev.60 inputs.')
    prepared.set(name, source)
  }
  let source = prepared.get('draft-execution.js')
  source = replace(source, 'const target = definition.binding(profile);', 'const target = await definition.binding(profile, fixedContext);')
  prepared.set('draft-execution.js', source)
  source = prepared.get('workflow-resolve-form.js')
  source = replace(source, 'async function selectWorkflow(client, operator, input)', 'export async function selectWorkflow(client, operator, input)')
  source = "import { travelWorkflowKind } from '../../../desktop/travel-intent.js';\n" + source
  source = replace(source, '    const query = searchKey(keyword);', "    const query = searchKey(keyword);\n    const workflowKind = travelWorkflowKind(keyword);")
  source = replace(source, 'workflowName !== null && searchKey(workflowName).includes(query)', 'workflowName !== null && (searchKey(workflowName).includes(query) || (workflowKind && travelWorkflowKind(workflowName) === workflowKind))')
  prepared.set('workflow-resolve-form.js', source)
  source = prepared.get('workflow-draft.js')
  const start = source.indexOf('function configuredDraft('), end = source.indexOf('function byFieldId(', start)
  if (start < 0 || end < 0) throw new Error('Dynamic workflow draft binding seam changed.')
  source = source.slice(0, start) + source.slice(end)
  source = "import { resolveBinding } from './desktop-workflow-policy.js';\n" + source
  source = replace(source, 'binding: profile => configuredDraft(profile.connection, input.workflowId),', 'binding: (profile, context) => resolveBinding(profile, input.workflowId, context),')
  source = replace(source, 'const target = configuredDraft(client.profile.connection, values.workflowId);', 'const target = await resolveBinding(client.profile, values.workflowId, client);')
  source = replace(source, "            const reference = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest',\n                query: operator.query({ requestId: target.bindingRequestId }) }, { preserveNumbers: true, signal: client.budget.signal });\n            assertDraftReference(reference, target);", "            if (target.bindingRequestId) {\n                const reference = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest',\n                    query: operator.query({ requestId: target.bindingRequestId }) }, { preserveNumbers: true, signal: client.budget.signal });\n                assertDraftReference(reference, target);\n            }")
  prepared.set('workflow-draft.js', source)
  source = prepared.get('workflow-form-fill.js')
  const bindingStart = source.indexOf('function binding('), bindingEnd = source.indexOf('/** Skip only row-level audit timestamps', bindingStart)
  if (bindingStart < 0 || bindingEnd < 0) throw new Error('Dynamic workflow fill binding seam changed.')
  source = source.slice(0, bindingStart) + source.slice(bindingEnd)
  source = "import { resolveBinding } from './desktop-workflow-policy.js';\n" + source
  source = replace(source, 'const target = binding(client.profile, input.workflowId);', 'const target = await resolveBinding(client.profile, input.workflowId, client);')
  source = replace(source, 'const profile = await loadOaProfile(fixed, budget), target = binding(profile, input.workflowId);', 'const profile = await loadOaProfile(fixed, budget), target = await resolveBinding(profile, input.workflowId, fixed);')
  source = replace(source, '    assertDraftReference(await readRequest(client, operator, target.bindingRequestId), target);', '    if (target.bindingRequestId) assertDraftReference(await readRequest(client, operator, target.bindingRequestId), target);')
  prepared.set('workflow-form-fill.js', source)
  source = prepared.get('session.js')
  source = replace(source, 'return Object.freeze({ profile: profile.name, connectionId: selected.id, connection, stateHome, env, normalizedBase, binding, contextHash });',
    `const resolved = Object.freeze({ profile: profile.name, connectionId: selected.id, connection, stateHome, env, normalizedBase, binding, contextHash });
    return context.resolveOaProfile ? budget.wait(() => context.resolveOaProfile(resolved,
        { ...context, signal: budget.signal, timeoutMs: Math.max(1, Math.floor(budget.at - performance.now())) })) : resolved;`)
  prepared.set('session.js', source)
  const executePath = join(root, 'dist/runtime/execute.js')
  const execute = await readFile(executePath, 'utf8')
  if (hash(execute) !== 'd6f31b17094dc85b97c5412826be0b75f4a53390908cfccaceeca7a36d365d6d') throw new Error('Dynamic workflow selection requires the pinned dev.60 executor.')
  const selectedExecute = replace(execute, 'const result = await handler(input, context);',
    `const { operationContext } = await import('../providers/oa/desktop-workflow-policy.js');
    const result = await handler(input, await operationContext(id, input, context));`)
  const catalogPath = join(root, 'dist/catalog/operations.js')
  const catalog = await readFile(catalogPath, 'utf8')
  if (hash(catalog) !== 'c2155b655d008df153ee73de446efe8f1101d505dc99ddfd7145fe77c12c1911') {
    throw new Error('Dynamic workflow compatibility requires the exact pinned dev.60 catalog.')
  }
  // Different operations can legitimately share the same prepared-result shape.
  // Keep each operation's input/output schema; the cross-operation union is inclusive.
  const preparedCatalog = replace(catalog, 'const trackedWriteResult = { oneOf:', 'const trackedWriteResult = { anyOf:')
  const homePath = join(root, 'dist/compat/oa-expense/home-expense.js')
  const homeFormPath = join(root, 'dist/compat/oa-expense/home-expense-form.js')
  let home = await readFile(homePath, 'utf8'), homeForm = await readFile(homeFormPath, 'utf8')
  if (hash(home) !== 'db7ad9ade7fb6ae38d96fb74b0dd0656977938521d29ec3b066caec25c5ba245' ||
      hash(homeForm) !== 'eff8a2c3d78f1f5c6ca27048785b69b8a4b33b33b480dd6ea1f550331237d840') {
    throw new Error('Dynamic home-workflow compatibility requires the exact pinned dev.60 inputs.')
  }
  home = replace(home, 'target.workflowId !== homeExpenseWorkflowId || target.formId !== homeExpenseFormId', 'target.formId !== homeExpenseFormId')
  homeForm = replace(homeForm, "    required: ['expenseType', 'mode', 'reimburseeName', 'applicationDate', 'reason', 'trips', 'materials'], properties: {", "    required: ['expenseType', 'mode', 'reimburseeName', 'applicationDate', 'reason', 'trips', 'materials'], properties: {\n        workflowId: " + JSON.stringify(workflowIdSchema) + ',')
  homeForm = replace(homeForm, "const result = { expenseType: 'home-travel',", "const result = { ...(value.workflowId === undefined ? {} : { workflowId: value.workflowId }), expenseType: 'home-travel',")
  const applicationPath = join(root, 'dist/providers/oa/travel-application.js')
  let application = await readFile(applicationPath, 'utf8')
  if (hash(application) !== '551d5c914b40011212de9aa67382d8bf311d0d7b87e8581049cafe9434731fce') throw new Error('Dynamic travel-application compatibility requires pinned dev.60.')
  application = replace(application, 'if (target.workflowId !== workflowId || target.formId !== formId)', 'if (target.formId !== formId)')
  application = replace(application, "        const reference = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest',\n            query: operator.query({ requestId: target.bindingRequestId }) }, { signal: client.budget.signal, preserveNumbers: true });\n        assertDraftReference(reference, target, 'OA_TRAVEL_APPLICATION_BINDING_MISMATCH');", "        if (target.bindingRequestId) {\n            const reference = await client.request({ method: 'GET', path: '/api/fna/workflow/core/paService/v1/getWorkflowRequest',\n                query: operator.query({ requestId: target.bindingRequestId }) }, { signal: client.budget.signal, preserveNumbers: true });\n            assertDraftReference(reference, target, 'OA_TRAVEL_APPLICATION_BINDING_MISMATCH');\n        }")
  const invoiceLinkPath = join(root, 'dist/compat/oa-expense/expense-invoice-link-form.js')
  const invoiceLink = await readFile(invoiceLinkPath, 'utf8')
  if (hash(invoiceLink) !== 'df6c18e3cb43ba6fb7727e2468f00ac2cc234914e629bc1fd67dccfd7e0159ff') throw new Error('Invoice append guard requires pinned dev.60.')
  let guardedInvoiceLink = replace(invoiceLink,
    '        const desiredIds = new Set(input.invoices.map(invoice => invoice.infoId));',
    `        if (input.expenseType !== 'home-travel') {
            const expenseTickets = new Set(snapshot.rows.filter(row => row.fieldId === travel.note.fieldId && typeof row.content === 'string')
                .map(row => /^票号([0-9]{20})；/u.exec(row.content)?.[1]).filter(Boolean));
            if (snapshot.rows.some(row => row.fieldId === travel.description.fieldId && typeof row.content === 'string' &&
                expenseTickets.has(/；票号([0-9]{20})；购买方/u.exec(row.content)?.[1]))) {
                error('HUAQING_OA_INVOICE_APPEND_BLOCKED', 'This draft already has matched expense and invoice text rows. Keep those rows; this append-only tool cannot link them in place.');
            }
        }
        const desiredIds = new Set(input.invoices.map(invoice => invoice.infoId));`)
  guardedInvoiceLink = replace(guardedInvoiceLink, "mode: { const: 'invoice-link' }, targetRequestId:", "mode: { const: 'invoice-link' }, existingRowsOnly: { const: true }, targetRequestId:")
  guardedInvoiceLink = replace(guardedInvoiceLink, '    let invoiceIndices, preserved = snapshot.rows;', `    if (input.existingRowsOnly) {
        if (input.expenseType === 'home-travel') invalid();
        if (!options.after && snapshot.revision !== input.expectedRevision)
            error('OA_EXPENSE_INVOICE_LINK_REVISION_MISMATCH', 'The expense revision changed before invoice association.');
        const indices = [];
        const controlled = new Set();
        const form = { formId: fields.formId, module: 'workflow', dataDetails: [] };
        for (const invoice of input.invoices) {
            const memo = invoice.description + '；票号' + invoice.number + '；购买方' + invoice.buyer;
            const matches = snapshot.rows.filter(row => row.fieldId === fields.description.fieldId &&
                row.content === memo + (options.after ? '；已关联' : '；待关联'));
            if (matches.length !== 1 || matches[0].dataIndex == null || indices.includes(matches[0].dataIndex)) mismatch();
            const index = matches[0].dataIndex;
            const cell = field => snapshot.rows.find(row => row.dataIndex === index && row.fieldId === field.fieldId);
            const date = cell(fields.invoiceDate)?.content;
            if (![invoice.date, invoice.date + ' 00:00:00', invoice.date + 'T00:00:00'].includes(date) ||
                    invoice.claimedAmount === undefined || !amount(cell(fields.invoiceAmount)?.content, invoice.claimedAmount)) mismatch();
            const entity = cell(fields.invoice);
            const buyer = cell(fields.buyer);
            const referenced = snapshot.rows.filter(row => row.fieldId === fields.invoice.fieldId &&
                row.dataOptions.some(option => option.optionId === invoice.infoId));
            if (options.after ? !entity || optionId(entity, fields) !== invoice.infoId || referenced.length !== 1 || buyer?.content !== invoice.buyer :
                referenced.length || entity && (entity.dataOptions.length || !blank(entity.content)) || buyer && !blank(buyer.content) && buyer.content !== invoice.buyer) mismatch();
            indices.push(index);
            for (const field of [fields.invoice, fields.buyer, fields.description]) controlled.add(field.fieldId + ':' + index);
            form.dataDetails.push({ fieldId: fields.invoice.fieldId, dataIndex: index, dataOptions: [{ optionId: invoice.infoId }] },
                { fieldId: fields.buyer.fieldId, dataIndex: index, content: invoice.buyer },
                { fieldId: fields.description.fieldId, dataIndex: index, content: memo + '；已关联' });
        }
        const preserved = snapshot.rows.filter(row => !controlled.has(row.fieldId + ':' + row.dataIndex));
        const preservedFingerprint = hashWriteInput({ contract, targetRequestId: snapshot.targetRequestId, operatorId: snapshot.operatorId,
            workflowId: snapshot.workflowId, formId: snapshot.formId, formDataId: snapshot.formDataId, module: 'workflow', rows: preserved });
        return { snapshot, form, preservedFingerprint, invoiceIndices: indices };
    }
    let invoiceIndices, preserved = snapshot.rows;`)
  await writeFile(invoiceLinkPath, marker + guardedInvoiceLink)
  await mkdir(join(root, 'desktop'), { recursive: true })
  await copyFile(new URL('../../packages/hqharness-oa-cli/dynamic-workflow-policy.js', import.meta.url), join(root, 'desktop/dynamic-workflow-policy.js'))
  await copyFile(new URL('../../packages/hqharness-oa-cli/runtime-workflow-selection.js', import.meta.url), join(root, 'desktop/runtime-workflow-selection.js'))
  await copyFile(new URL('../../packages/hqharness-oa-cli/travel-intent.js', import.meta.url), join(root, 'desktop/travel-intent.js'))
  await copyFile(new URL('../../packages/hqharness-oa-cli/payment-preference.js', import.meta.url), join(root, 'desktop/payment-preference.js'))
  const paymentPath = join(root, 'dist/compat/oa-expense/payment-fill.js')
  let payment = await readFile(paymentPath, 'utf8')
  if (hash(payment) !== 'eaa141eaab4c4fd318d2a72174b232e8414f3f0b2bebe2d3b60dc8ac16471f2b') throw new Error('Payment preferences require the pinned dev.60 payment adapter.')
  payment = "import { createPaymentPreferences } from '../../../desktop/payment-preference.js';\nimport { createConfiguredCredentialStore } from '../../runtime/credentials.js';\nconst paymentPreferences = createPaymentPreferences(createConfiguredCredentialStore);\n" + payment
  payment = replace(payment, 'export function runExpensePaymentFill(action, raw, context, executionId) {\n    return runExpenseDraftPatch({',
    'export async function runExpensePaymentFill(action, raw, context, executionId) {\n    const env = context.config?.env ?? process.env;\n    let pendingPreference;\n    const result = await runExpenseDraftPatch({')
  payment = replace(payment,
    'const account = input.payment ? { ...input.payment, sourceRequestId: null }\n                : await resolveExpensePaymentSource(client, operator, { ...input, travelerId, travelerName: traveler.name });',
    'const preferenceProfile = { ...client.profile, env };\n            const remembered = !input.payment && !input.sourceRequestId ? await paymentPreferences.obtain(preferenceProfile, operator.operatorId, travelerId, traveler.name) : undefined;\n            const explicit = input.payment ?? remembered;\n            if (!explicit && !input.sourceRequestId && (env.HQHARNESS_OA_PAYMENT_MEMORY_ONLY === "1" || env.HQHARNESS_OA_PAYMENT_MEMORY_ONLY === "self-history" && travelerId !== operator.operatorId)) {\n                throw new CliError("OA_EXPENSE_PAYMENT_PREFERENCE_MISSING", "No saved account for this traveler. Keep the draft and report the missing account at the end.", { exitCode: 6 });\n            }\n            const account = explicit ? { ...explicit, sourceRequestId: null }\n                : await resolveExpensePaymentSource(client, operator, { ...input, travelerId, travelerName: traveler.name });')
  payment = replace(payment,
    'async observe() { return observe(inspectExpensePaymentFill(await read(true), account, { after: true })); }',
    `async observe() {
                    const verified = observe(inspectExpensePaymentFill(await read(true), account, { after: true }));
                    if (input.payment && env.HQHARNESS_OA_REMEMBER_PAYMENT === '1') {
                        pendingPreference = [preferenceProfile, operator.operatorId, travelerId, input.payment];
                    } else if (remembered) verified.data.paymentPreference = 'reused';
                    return verified;
                }`)
  payment = replace(payment, "businessComplete: { const: false }, dryRun: { type: 'boolean' },",
    "businessComplete: { const: false }, dryRun: { type: 'boolean' }, paymentPreference: { enum: ['saved', 'reused', 'unavailable'] },")
  payment = replace(payment, 'paymentSaved: readback !==',
    '...(observation?.paymentPreference ? { paymentPreference: observation.paymentPreference } : {}),\n                paymentSaved: readback !==')
  payment = replace(payment, '}, action, raw, context, executionId);',
    "}, action, raw, context, executionId);\n    if (result.readback === 'live' && pendingPreference) {\n        return { ...result, paymentPreference: await paymentPreferences.remember(...pendingPreference) ? 'saved' : 'unavailable' };\n    }\n    return result;")
  await writeFile(paymentPath, marker + payment)
  await writeFile(join(folder, 'desktop-workflow-policy.js'), `
import { createDynamicWorkflowPolicy } from '../../../desktop/dynamic-workflow-policy.js'
import { createRuntimeWorkflowSelection } from '../../../desktop/runtime-workflow-selection.js'
import { CliError } from '../../runtime/errors.js'
import { selectWorkflow } from './workflow-resolve-form.js'
import { verifyOaOperator } from './identity.js'
import { OaFormReader } from './form.js'
import { withOaClient, resolveOaWriteRecord } from './session.js'
import { readOaCreatableWorkflows } from './workflow.js'
import { homeExpenseFormId } from '../../compat/oa-expense/home-expense-form.js'
import { expenseFormId } from '../../compat/oa-expense/expense-form.js'
const policy = createDynamicWorkflowPolicy({ CliError, selectWorkflow, verifyOaOperator, OaFormReader, withOaClient, readOaCreatableWorkflows })
export const { resolveBinding, plan } = policy
export const operationContext = createRuntimeWorkflowSelection({ CliError, withOaClient, verifyOaOperator, resolveOaWriteRecord, policy, expenseFormId, homeExpenseFormId,
  travelApplicationFormId: '1252645220705984513' })
`)
  for (const [name, value] of prepared) await writeFile(join(folder, name), marker + value)
  await writeFile(catalogPath, marker + preparedCatalog)
  await writeFile(homePath, marker + home)
  await writeFile(homeFormPath, marker + homeForm)
  await writeFile(executePath, marker + selectedExecute)
  await writeFile(applicationPath, marker + application)
}
