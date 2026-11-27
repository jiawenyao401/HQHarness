import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const marker = '// hqharness-reception-stable-readback-v1'
const sources = new Set([
  '8340de02154414ca6b118b0159d923b668226a0bd5f2130170bee7800725d8b7',
  '971529fd03deba696a917c286de40effa0c4252ffe366fa4a7d92eec31763cff'
])

/** Ignore OA browser hydration timing, while binding all business values and identities. */
export function patchReceptionReadback(source) {
  if (source.includes(marker)) return source
  if (!sources.has(createHash('sha256').update(source).digest('hex'))) {
    throw new Error('Reception readback compatibility requires the pinned dev.73 form-fill source.')
  }
  const begin = source.indexOf('function snapshot(draft, metadata) {')
  const end = source.indexOf('\nfunction missingRequiredFields(', begin)
  if (begin < 0 || end < 0) throw new Error('Reception snapshot boundary missing.')
  return source.slice(0, begin) + `${marker}
function snapshot(draft, metadata) {
    const { form } = draft;
    const rows = readOaDraftRows(form, draft.rows, new Map(metadata.map(f => [f.fieldId, f.subFormId])), invalidTarget);
    const { dataDetails: _rows, createTime: _created, updateTime: _updated, ...header } = form;
    const browsers = new Set(metadata.filter(field => ['Workflow', 'EinvoiceComponent'].includes(field.componentKey)).map(field => field.fieldId));
    const stableRows = rows.map(cell => {
        if (!browsers.has(cell.fieldId) || !Array.isArray(cell.row.dataOptions)) return cell;
        return { ...cell, row: { ...cell.row, dataOptions: cell.row.dataOptions.map(option => {
            if (!option || typeof option !== 'object' || Array.isArray(option) ||
                !option.optionObj || typeof option.optionObj !== 'object' || Array.isArray(option.optionObj)) return option;
            const { costTimeInfo: _elapsed, ...optionObj } = option.optionObj;
            return { ...option, optionObj };
        }) } };
    });
    return { header, rows: stableRows };
}
` + source.slice(end)
}

export async function installReceptionReadback(root) {
  const file = join(root, 'dist/providers/oa/workflow-form-fill.js')
  const source = await readFile(file, 'utf8')
  const updated = patchReceptionReadback(source)
  if (updated !== source) await writeFile(file, updated)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await installReceptionReadback(process.argv[2])
}
