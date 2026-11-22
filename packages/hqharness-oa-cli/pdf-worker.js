import { parentPort, workerData } from 'node:worker_threads'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// PDF.js treats Electron as a browser even under ELECTRON_RUN_AS_NODE. Only
// this isolated, short-lived parser worker adopts Node detection; the Harness
// process and its globals remain untouched.
if (process.versions.electron) delete process.versions.electron

try {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const assets = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))
  const loading = pdfjs.getDocument({ data: workerData.data, isEvalSupported: false, useWorkerFetch: false,
    standardFontDataUrl: `${join(assets, 'standard_fonts')}/`, cMapUrl: `${join(assets, 'cmaps')}/`, cMapPacked: true,
    wasmUrl: `${join(assets, 'wasm')}/` })
  try {
    const doc = await loading.promise
    if (workerData.headingOnly) {
      const page = await doc.getPage(1)
      const text = await page.getTextContent()
      parentPort.postMessage({ heading: text.items.map(item => item.str ?? '').join('').slice(0, 5000) })
    } else {
      const pages = []
      for (const n of workerData.pages) {
        if (!Number.isInteger(n) || n < 1 || n > doc.numPages) throw Error('Requested PDF page does not exist.')
        const page = await doc.getPage(n)
        const viewport = page.getViewport({ scale: Math.min(1.5, 1800 / Math.max(page.view[2] - page.view[0], page.view[3] - page.view[1])) })
        const canvas = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height))
        try {
          await page.render({ canvasContext: canvas.context, viewport }).promise
          pages.push({ page: n, png: canvas.canvas.toBuffer('image/png') })
        } finally { doc.canvasFactory.destroy(canvas); page.cleanup() }
      }
      parentPort.postMessage({ pageCount: doc.numPages, pages })
    }
  } finally { await loading.destroy() }
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : 'PDF parsing failed.' })
}
