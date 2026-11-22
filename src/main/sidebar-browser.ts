import { createHash, randomUUID } from 'node:crypto'
import { ipcMain, session, type BrowserWindow, type IpcMainInvokeEvent, type WebContents, type WebPreferences } from 'electron'
import { sidebarBrowserUrl, sidebarBrowserWorkspace, type SidebarBrowserReservation } from '../shared/sidebar-browser'

interface Reservation extends SidebarBrowserReservation { attached: boolean; guest?: WebContents }

/** Main-issued, single-use guest leases for the upstream native Sidebar Browser. */
export class SidebarBrowserHost {
  private leases = new Map<string, Reservation>()
  private configured = new Set<string>()
  constructor(private window: BrowserWindow, assertSender: (event: IpcMainInvokeEvent) => void) {
    ipcMain.handle('sidebar-browser:acquire', (event, workspace: unknown) => {
      assertSender(event)
      if (!sidebarBrowserWorkspace(workspace) || this.leases.size >= 24) throw new Error('Invalid browser workspace or too many browser tabs')
      const lease = randomUUID()
      const partition = `persist:hqharness-sidebar-${createHash('sha256').update(workspace).digest('hex')}`
      if (!this.configured.has(partition)) {
        const store = session.fromPartition(partition)
        store.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
        store.setPermissionCheckHandler(() => false)
        store.on('will-download', (_event, item) => item.setSaveDialogOptions({ title: 'Save browser download' }))
        this.configured.add(partition)
      }
      this.leases.set(lease, { lease, partition, attached: false })
      return { lease, partition }
    })
    ipcMain.handle('sidebar-browser:release', (event, lease: unknown) => {
      assertSender(event)
      if (typeof lease !== 'string') throw new Error('Invalid browser lease')
      const reservation = this.leases.get(lease)
      this.leases.delete(lease)
      if (reservation?.guest && !reservation.guest.isDestroyed()) reservation.guest.close()
    })
    window.webContents.on('did-attach-webview', (_event, guest) => {
      // Electron's webview name is not published as WebFrameMain.name on every build.
      // Attachment already consumed a lease; match the forced, isolated storage account.
      const reservation = [...this.leases.values()].find(value => value.attached && !value.guest &&
        guest.session === session.fromPartition(value.partition))
      const lease = reservation?.lease
      if (!reservation?.attached || reservation.guest) { guest.close(); return }
      reservation.guest = guest
      guest.setWindowOpenHandler(({ url }) => {
        const target = sidebarBrowserUrl(url)
        if (target && !window.isDestroyed()) window.webContents.send('sidebar-browser:open-requested', { lease, url: target })
        return { action: 'deny' }
      })
      const guard = (event: { preventDefault(): void }, url: string): void => {
        if (!sidebarBrowserUrl(url)) event.preventDefault()
      }
      guest.on('will-navigate', guard)
      guest.on('will-redirect', guard)
      guest.on('will-attach-webview', event => event.preventDefault())
      guest.once('destroyed', () => { if (lease) this.leases.delete(lease) })
    })
    window.once('closed', () => this.dispose())
  }

  /** Authorize only a main-issued blank bootstrap, then replace all guest privileges. */
  allowGuest(preferences: WebPreferences, params: Record<string, string>): boolean {
    const lease = params.src?.startsWith('about:blank#') ? params.src.slice('about:blank#'.length) : undefined
    const reservation = lease ? this.leases.get(lease) : undefined
    if (!reservation || reservation.attached || params.partition !== reservation.partition) return false
    reservation.attached = true
    delete preferences.preload
    delete preferences.session
    Object.assign(preferences, { partition: reservation.partition, nodeIntegration: false, nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false,
      plugins: false, experimentalFeatures: false, additionalArguments: [`--hq-sidebar-lease=${lease}`] })
    return true
  }

  private dispose(): void {
    ipcMain.removeHandler('sidebar-browser:acquire')
    ipcMain.removeHandler('sidebar-browser:release')
    for (const { guest } of this.leases.values()) if (guest && !guest.isDestroyed()) guest.close()
    this.leases.clear()
  }
}
