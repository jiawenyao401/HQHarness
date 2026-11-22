import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const within = (root, path) => {
  const tail = relative(root, path)
  return tail.length > 0 && tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail)
}

const materialDenied = () => new HarnessError(
  'Use regular files in the current workspace or files uploaded by the user to this conversation. Save downloaded files inside the workspace using a new name.',
  'HUAQING_OA_MATERIAL_OUTSIDE_WORKSPACE'
)

/** Listing is bounded to this session's workspace; no arbitrary directory access. */
export async function scopeMaterialDirectory(ctx, exec, directory) {
  const session = exec.agent?.session
  if (!session?.header?.cwd) throw materialDenied()
  try {
    const policy = ctx.sandboxPolicy.resolve({ session })
    const root = await realpath(policy.workspaceRoot)
    const path = directory ?? root
    if (root !== await realpath(session.header.cwd) || typeof path !== 'string' || !isAbsolute(path) || /[\u0000-\u001f\u007f]/u.test(path)) throw materialDenied()
    const canonical = await realpath(path)
    if ((canonical !== root && !within(root, canonical)) || !(await lstat(canonical)).isDirectory()) throw materialDenied()
    exec.signal?.throwIfAborted()
    return canonical
  } catch {
    exec.signal?.throwIfAborted()
    throw materialDenied()
  }
}

/** The model sees the same local path from the Harness attachment projection.
 * Only exact file refs from human messages in this Session grant read access.
 */
export function uploadedMaterialEntries(ctx, session, claimed = []) {
  const attachments = ctx.get('attachments')
  const files = new Map()
  if (!attachments?.fileHostPath || !session) return []
  for (const event of [...session.snapshotEvents(), ...claimed.map(data => ({ type: 'user/message', data }))]) {
    if (event.type !== 'user/message' || event.data.source?.kind !== 'user') continue
    for (const block of event.data.content) {
      if (block.type === 'file' && block.attachment) {
        const path = attachments.fileHostPath(block.attachment)
        if (typeof path === 'string' && isAbsolute(path)) files.set(path, { path, name: block.attachment.name ?? basename(path), source: 'upload' })
      }
    }
  }
  return [...files.values()]
}

/** OA operations taking original files use path, paths, material.path, and
 * materials[].path. Preserve the single canonical path across prepare/apply.
 * A destination is exclusive, and its real parent must be inside the workspace.
 */
export async function scopeMaterials(ctx, exec, input, allowDestination) {
  const hasDestination = allowDestination && Object.hasOwn(input, 'targetPath')
  const single = Object.hasOwn(input, 'path')
  const multiple = Array.isArray(input.paths)
  const material = record(input.material) && Object.hasOwn(input.material, 'path')
  const materials = Array.isArray(input.materials) && input.materials.some(item => record(item) && Object.hasOwn(item, 'path'))
  if (!hasDestination && !single && !multiple && !material && !materials) return input

  const session = exec.agent?.session
  if (!session) throw materialDenied()
  const policy = session.header?.cwd ? ctx.sandboxPolicy.resolve({ session }) : null
  if (hasDestination && !policy) throw materialDenied()
  if (hasDestination && policy.mode === 'read-only') throw new HarnessError('Enable workspace writes before downloading an OA attachment.', 'HUAQING_OA_WORKSPACE_READ_ONLY')
  try {
    const root = policy ? await realpath(policy.workspaceRoot) : null
    if (root && (root !== await realpath(session.header.cwd) || !(await lstat(root)).isDirectory())) throw materialDenied()
    const validatePath = path => {
      exec.signal?.throwIfAborted()
      if (typeof path !== 'string' || !isAbsolute(path) || /[\u0000-\u001f\u007f]/u.test(path)) throw materialDenied()
    }
    let uploaded
    const read = async path => {
      validatePath(path)
      uploaded ??= new Set(uploadedMaterialEntries(ctx, session, exec.claimedHumanMessages).map(file => file.path))
      if (uploaded.has(path) && (await lstat(path)).isFile()) return path
      const canonical = await realpath(path)
      if (root && within(root, canonical) && (await lstat(canonical)).isFile()) return canonical
      throw materialDenied()
    }

    const normalized = { ...input }
    if (single) normalized.path = await read(input.path)
    if (multiple) {
      if (input.paths.length > 10) throw materialDenied()
      normalized.paths = await Promise.all(input.paths.map(read))
    }
    if (material) normalized.material = { ...input.material, path: await read(input.material.path) }
    if (materials) {
      if (input.materials.length > 10) throw materialDenied()
      normalized.materials = await Promise.all(input.materials.map(async item =>
        record(item) && Object.hasOwn(item, 'path') ? { ...item, path: await read(item.path) } : item))
    }
    if (hasDestination) {
      validatePath(input.targetPath)
      const parent = await realpath(dirname(input.targetPath))
      const destination = join(parent, basename(input.targetPath))
      if (!within(root, destination) || !(await lstat(parent)).isDirectory()) throw materialDenied()
      normalized.targetPath = destination
    }
    return normalized
  } catch {
    exec.signal?.throwIfAborted()
    throw materialDenied()
  }
}
