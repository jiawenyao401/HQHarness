import { installSplitPayments } from './e10-split.mjs'
import { createHash } from 'node:crypto'
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Replay the E10 contract onto either of the pinned distribution trees during install.
export async function prepareE10Compatibility(root) {
  const marker = '// hqharness-e10-expense-v1\n'
  async function patch(path, hashes, transform) {
    const file = join(root, 'dist', path)
    const original = await readFile(file, 'utf8')
    if (!hashes.includes(createHash('sha256').update(original).digest('hex'))) throw Error('Unexpected E10 source: ' + path)
    await writeFile(file, marker + transform(original))
  }
  const oa = 'providers/oa/'
  const expense = 'compat/oa-expense/'
  await copyFile(new URL('./e10-support-formats.mjs', import.meta.url), join(root, 'dist', oa, 'e10-support-formats.mjs'))
  await patch(oa + 'attachment-format.js', ['f80154ea054398b96d3b26ff8c9925073cbac113cd86ac7ab2a1b4e7a5f7cfe3', '6545d33bffb8e24418c5dbb447995c3bc1bbb3c8bb3dbc8a0e72ea659d1b9d4a'], s =>
    "import { supportMediaTypes } from './e10-support-formats.mjs';\n" + s
      .replace('oaDocumentMediaTypes = {', 'oaDocumentMediaTypes = { ...supportMediaTypes,')
      .replace(/const suffix = [^\n]+;\n    return suffix\?\.toLowerCase\(\);/, "const ext = name.split('.').at(-1)?.toLowerCase();\n    return name.includes('.') && Object.hasOwn(oaDocumentMediaTypes, ext) ? ext : undefined;")
      .replace('function hasZipPackageParts(', 'export function hasZipPackageParts('))
  await patch(oa + 'transport.js', ['d77fb92af98a9d68f1973ed7fe80173bb6a23956c802d1b15ebd5af578731dfb'], s =>
    s.replace('MAX_OA_ATTACHMENT_BYTES = 16 *', 'MAX_OA_ATTACHMENT_BYTES = 256 *'))
  await patch(oa + 'attachments.js', ['f1f0d8bbec2c5c412bbdb3d1dbeffcca5e2d39c14f6f34cc4e130654255371fb','5bf1910761e4c8c00092d3fbb54c61ff8881487f10c85e582b3c1a0b1bd73dff'], s =>
    "import { supportsSignature } from './e10-support-formats.mjs';\n" + s
      .replace('import { hasOfdPackageSignature', 'import { hasZipPackageParts, hasOfdPackageSignature')
      .replace(/OA_INSPECT_MEDIA_TYPES = \[\.\.\.documents,[^\n]+;/, 'OA_INSPECT_MEDIA_TYPES = [...new Set(documents)];')
      .replace('MAX_TOTAL_BYTES = 32 * 1024 * 1024', 'MAX_TOTAL_BYTES = MAX_OA_ATTACHMENT_BYTES')
      .replace("document: 'PDF, DOC or DOCX attachments'", "document: 'E10 supporting attachments'")
      .replace("document: 'PDF, OFD, DOC or DOCX attachments'", "document: 'E10 supporting attachments'")
      .replace("inspect: 'PDF, OFD, DOC, DOCX, PNG or JPEG materials'", "inspect: 'E10 supporting attachments and invoices'")
      .replace('signatureMatches(bytes, mediaType) {', 'signatureMatches(bytes, mediaType, name) {')
      .replace('    return bytes.length >= 5', "    if (mediaType !== 'image/jpeg') return supportsSignature(bytes, oaDocumentExtension(name), hasZipPackageParts);\n    return bytes.length >= 5")
      .replace('!signatureMatches(bytes, mediaType)', '!signatureMatches(bytes, mediaType, name)')
      .replace('remaining, mediaType, signal, fileReadPolicy)', 'remaining, mediaType, signal, fileReadPolicy, retainBlob)')
      .replace('if (documents.some(type => type === mediaType) || mediaType === oaInvoiceMediaTypes.ofd)', 'if (retainBlob)')
      .replace('options.signal, options.fileReadPolicy);', "options.signal, options.fileReadPolicy, options.retainBlob !== false);")
      .replace('16 MiB per-file or 32 MiB total', '256 MiB per-file or 256 MiB per-batch'))
  await patch(oa + 'file-inspect.js', ['17795ddd689fad2bef6dae43fbf36ff9c656a5ede749cdbb8384447f68548f4a'], s =>
    s.replace('snapshotOaMaterials(paths, options)', 'snapshotOaMaterials(paths, { ...options, retainBlob: false })'))
  await patch(expense + 'expense-workflow-input.js', ['e6940f27f637a80faf94b24a92d7103aeffc212dd9a7a998fd91cdf6e6266e1f'], s =>
    "import { oaDocumentMediaTypes } from '../../providers/oa/attachment-format.js';\n" + s.replace(/const documentPath = [^\n]+;/,
      "const extensions = Object.keys(oaDocumentMediaTypes).map(ext => ext.replace(/[a-z]/gu, c => '[' + c + c.toUpperCase() + ']'));\n" +
      "const documentPath = { ...invoiceOriginalPathSchema, pattern: '\\\\.(?:' + extensions.join('|') + ')(?![\\\\s\\\\S])' };"))
  await patch(expense + 'expense-complete-form.js', ['3f58061bec6a3a8ee0112091c14ca829e92ba1d9a0e6e95fffdd4c670210bd92'], s =>
    s.replace("content('invoiceAmount', invoice.claimedAmount", "content('invoiceAmount', invoice.totalAmount"))
  await patch(expense + 'expense-invoice-link-form.js', ['c3ef48e4bdb89e580a6675938c55cd4277ab940d13747c4a34fb4d1c90c1f4b5','df6c18e3cb43ba6fb7727e2468f00ac2cc234914e629bc1fd67dccfd7e0159ff'], s =>
    s.replace('...(invoice.claimedAmount === undefined ? [] : [{ fieldId: fields.invoiceAmount.fieldId, dataIndex, content: invoice.claimedAmount }])',
      '...(fields.faceAmount && invoice.claimedAmount === undefined ? [] : [{ fieldId: fields.invoiceAmount.fieldId, dataIndex, content: fields.faceAmount ? invoice.claimedAmount : invoice.totalAmount }])')
      .replace("(claim > total || (claim === 0n && value.expenseType !== 'home-travel'))", 'claim > total')
      .replace('invoice.claimedAmount === undefined || !amount(cell(fields.invoiceAmount)?.content, invoice.claimedAmount)', '!amount(cell(fields.invoiceAmount)?.content, invoice.totalAmount)'))
  await installSplitPayments(root)
  const catalogFile = join(root, 'docs/generated/command-catalog.json')
  const catalog = JSON.parse(await readFile(catalogFile, 'utf8'))
  const { catalogSnapshot } = await import(pathToFileURL(join(root, 'dist/catalog/operations.js')).href)
  const updated = new Map(catalogSnapshot().operations.map(entry => [entry.id, entry]))
  for (const entry of catalog.operations) {
    if (!['oa.file.inspect', 'oa.invoice.materials.check', 'oa.expense.draft'].includes(entry.id)) continue
    const current = updated.get(entry.id)
    entry.inputSchema = current.inputSchema
    entry.outputSchema = current.outputSchema
    if (entry.id === 'oa.file.inspect') entry.description = 'Inspect E10 supporting documents and invoice originals, up to 256 MiB per file and batch.'
  }
  await writeFile(catalogFile, JSON.stringify(catalog, null, 2) + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await prepareE10Compatibility(process.argv[2])
