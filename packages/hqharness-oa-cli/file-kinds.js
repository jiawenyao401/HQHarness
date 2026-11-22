import { extname } from 'node:path'

const documents = new Set(['.pdf', '.ofd', '.xml'])
const archives = /\.(?:zip|7z|rar|tar(?:\.(?:gz|xz))?|tgz|txz|r\d{2}|z\d{2}|(?:zip|7z|rar|tar(?:\.(?:gz|xz))?|tgz|txz)\.\d{3,})$/iu

export function offlineFileKind(name) {
  const extension = extname(name).toLowerCase()
  if (documents.has(extension)) return extension.slice(1)
  return archives.test(name) ? 'archive' : null
}
