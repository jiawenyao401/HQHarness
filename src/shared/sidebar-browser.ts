/** Narrow transport shared with the upstream Sidebar Browser carrier. */
export interface SidebarBrowserReservation { lease: string; partition: string }
export interface SidebarBrowserOpenRequest { lease: string; url: string }

export function sidebarBrowserUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8192) return null
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
  } catch { return null }
}

export function sidebarBrowserWorkspace(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && /^(?:cwd|session):[^\x00-\x1f]+$/u.test(value)
}
