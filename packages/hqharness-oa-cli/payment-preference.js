import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

const referencePattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u
const digits = value => typeof value === 'string' && /^[0-9]{8,34}$/u.test(value.replaceAll(/[\s-]/gu, ''))
const valid = value => value && [value.payee, value.bank].every(part =>
  typeof part === 'string' && part.trim() && part.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(part)) && digits(value.account)

export function createPaymentPreferences(createCredentialStore) {
  const location = (profile, operatorId, travelerId) => {
    const scope = createHash('sha256').update(JSON.stringify([
      'huaqing:oa-payment-preference:v1', profile.binding, profile.contextHash, operatorId, travelerId
    ])).digest('hex')
    const folder = join(profile.stateHome, 'payment-preferences')
    return { scope, folder, path: join(folder, scope + '.ref') }
  }

  async function reference(path) {
    let file
    try {
      file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const details = await file.stat()
      if (!details.isFile() || details.size !== 36 || process.platform !== 'win32' && (details.mode & 0o077)) return undefined
      const value = await file.readFile('utf8')
      return referencePattern.test(value) ? value : undefined
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    } finally { await file?.close() }
  }

  async function obtain(profile, operatorId, travelerId, travelerName) {
    try {
      const { scope, path } = location(profile, operatorId, travelerId)
      const id = await reference(path)
      if (!id) return undefined
      const { store } = await createCredentialStore({ stateHome: profile.stateHome, env: profile.env })
      const encrypted = await store.read(scope, id)
      if (!encrypted) return undefined
      const value = JSON.parse(encrypted)
      return valid(value) && value.payee === travelerName ? value : undefined
    } catch { return undefined }
  }

  async function remember(profile, operatorId, travelerId, payment) {
    if (!valid(payment)) return false
    const { scope, folder, path } = location(profile, operatorId, travelerId)
    const lock = path + '.lock'
    let locked = false
    let temp, created, store
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 })
      await mkdir(lock, { mode: 0o700 })
      locked = true
      const prior = await reference(path)
      const configured = await createCredentialStore({ stateHome: profile.stateHome, env: profile.env })
      store = configured.store
      const json = JSON.stringify({ payee: payment.payee, bank: payment.bank, account: payment.account })
      if (prior && await store.read(scope, prior) === json) return true
      created = await store.create(scope, json)
      temp = join(folder, '.' + randomUUID())
      const file = await open(temp, 'wx', 0o600)
      try { await file.writeFile(created); await file.sync() } finally { await file.close() }
      await rename(temp, path)
      created = undefined
      if (prior) await store.remove(scope, prior).catch(() => {})
      return true
    } catch { return false }
    finally {
      if (created) await store?.remove(scope, created).catch(() => {})
      if (temp) await rm(temp, { force: true }).catch(() => {})
      if (locked) await rm(lock, { recursive: true, force: true }).catch(() => {})
    }
  }
  return { obtain, remember }
}
