// Account grants come from the IPC's reconciled Server snapshot.
export function localPageAllowed(path: string, permissions: string[]) {
  if (path === '/') return permissions.includes('inventory.view') && permissions.includes('ipc.view')
  if (path === '/inventory' || path === '/transactions') return permissions.includes('inventory.view')
  if (path.startsWith('/cabinets')) return permissions.includes('cabinet.view')
  if (path === '/environment') return permissions.includes('environment.view')
  if (path === '/breakdown' || path === '/logs') return permissions.includes('ipc.view')
  if (path === '/operation' || path === '/system' || path === '/maintenance') return permissions.includes('ipc.view')
  return false
}

export function localHome(permissions: string[]) {
  if (localPageAllowed('/', permissions)) return '/'
  if (localPageAllowed('/cabinets', permissions)) return '/cabinets'
  if (localPageAllowed('/inventory', permissions)) return '/inventory'
  if (localPageAllowed('/environment', permissions)) return '/environment'
  return null
}
