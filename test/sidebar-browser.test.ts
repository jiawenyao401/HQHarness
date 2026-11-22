import { beforeEach, expect, it, vi } from 'vitest'
import { SidebarBrowserHost } from '../src/main/sidebar-browser'
import { sidebarBrowserUrl } from '../src/shared/sidebar-browser'
import type { BrowserWindow, WebPreferences } from 'electron'

// Electron test doubles erase varying callback signatures; assertions below exercise their payloads.
const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), sessions: new Map<string, object>() }))
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, fn: (...args: any[]) => any) => mocks.handlers.set(key, fn), removeHandler: (key: string) => mocks.handlers.delete(key) },
  session: { fromPartition: (partition: string) => {
    if (!mocks.sessions.has(partition)) mocks.sessions.set(partition, { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), on: vi.fn() })
    return mocks.sessions.get(partition)
  } }
}))
beforeEach(() => { mocks.handlers.clear(); mocks.sessions.clear() })
function setup() {
  const events = new Map<string, (...args: any[]) => void>()
  const sender = vi.fn()
  const window = { webContents: { on: (key: string, fn: (...args: any[]) => void) => events.set(key, fn), send: vi.fn() }, once: (key: string, fn: () => void) => events.set(key, fn), isDestroyed: () => false }
  const host = new SidebarBrowserHost(window as unknown as BrowserWindow, sender)
  const acquire = (workspace = 'cwd:/tmp/qa') => mocks.handlers.get('sidebar-browser:acquire')!({}, workspace)
  return { host, window, sender, events, acquire }
}
it('uses isolated persistent workspace storage and validates IPC callers', () => {
  const t = setup(), first = t.acquire(), second = t.acquire(), other = t.acquire('session:other')
  expect(t.sender).toHaveBeenCalledTimes(3)
  expect(first.partition).toBe(second.partition)
  expect(other.partition).not.toBe(first.partition)
  expect(first.lease).not.toBe(second.lease)
  expect(first.partition).toMatch(/^persist:hqharness-sidebar-[a-f0-9]{64}$/)
  expect(() => t.acquire('unscoped')).toThrow()
})
it('only accepts the single-use, main-issued blank bootstrap and removes guest privileges', () => {
  const { host, acquire } = setup(), r = acquire()
  const prefs: WebPreferences = { preload: '/untrusted.js', nodeIntegration: true, sandbox: false, webSecurity: false }
  expect(host.allowGuest(prefs, { src: 'https://other.test', partition: r.partition })).toBe(false)
  expect(host.allowGuest(prefs, { src: `about:blank#${r.lease}`, partition: 'persist:other' })).toBe(false)
  expect(host.allowGuest(prefs, { src: `about:blank#${r.lease}`, partition: r.partition })).toBe(true)
  expect(prefs.preload).toBeUndefined()
  expect(prefs).toMatchObject({ nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false })
  expect(host.allowGuest(prefs, { src: `about:blank#${r.lease}`, partition: r.partition })).toBe(false)
})
it('rejects guest attachment without a valid reservation', () => {
  const t = setup(), close = vi.fn()
  t.events.get('did-attach-webview')!({}, { mainFrame: { name: 'forged' }, session: {}, close })
  expect(close).toHaveBeenCalledOnce()
})
it('routes HTTP popups back through the owning sidebar and blocks privileged navigation', () => {
  const t = setup(), r = t.acquire()
  t.host.allowGuest({}, { src: `about:blank#${r.lease}`, partition: r.partition })
  const guestEvents = new Map<string, (...args: any[]) => void>()
  let popup: (request: { url: string }) => object = () => ({})
  const guest = { mainFrame: { name: r.lease }, session: mocks.sessions.get(r.partition), close: vi.fn(), isDestroyed: () => false,
    setWindowOpenHandler: (fn: typeof popup) => { popup = fn }, on: (key: string, fn: (...args: any[]) => void) => guestEvents.set(key, fn), once: vi.fn() }
  t.events.get('did-attach-webview')!({}, guest)
  expect(popup({ url: 'https://oa.test/form' })).toEqual({ action: 'deny' })
  expect(t.window.webContents.send).toHaveBeenCalledWith('sidebar-browser:open-requested', { lease: r.lease, url: 'https://oa.test/form' })
  const event = { preventDefault: vi.fn() }
  guestEvents.get('will-navigate')!(event, 'file:///etc/passwd')
  expect(event.preventDefault).toHaveBeenCalledOnce()
  mocks.handlers.get('sidebar-browser:release')!({}, r.lease)
  expect(guest.close).toHaveBeenCalledOnce()
})
it.each(['file:///tmp/a', 'javascript:alert(1)', 'https://user:password@oa.test', null])('refuses non-web or credential-bearing destinations %s', url => {
  expect(sidebarBrowserUrl(url)).toBeNull()
})
it('releases listeners and reservations when the owner closes', () => {
  const t = setup(); t.acquire(); t.events.get('closed')!()
  expect(mocks.handlers.size).toBe(0)
})
