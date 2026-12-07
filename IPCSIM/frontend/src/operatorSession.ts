// The edge's existing /operator/session is the authority. Never restore grants
// from browser storage or infer capabilities from a role/display name.
export interface OperatorIdentity {
  id: number
  username: string
  permissions: string[]
  roles: string[]
  authenticated: true
}

let verified: { session: string; identity: OperatorIdentity } | null = null
export const OPERATOR_INVALIDATED = 'edge-operator-invalidated'

export function acceptOperator(session: string, data: unknown): OperatorIdentity {
  const value = data as OperatorIdentity
  if (!session || !value || value.authenticated !== true || !Number.isInteger(value.id) || value.id <= 0 ||
      typeof value.username !== 'string' || !value.username ||
      !Array.isArray(value.permissions) || !value.permissions.every(p => typeof p === 'string') ||
      !Array.isArray(value.roles) || !value.roles.every(role => typeof role === 'string')) {
    clearOperator()
    throw new Error('Invalid operator identity returned by the IPC')
  }
  verified = { session, identity: { ...value, permissions: [...value.permissions], roles: [...value.roles] } }
  return verified.identity
}

export function clearOperator() {
  verified = null
}

export function operatorCan(permission: string, session: string) {
  return !!verified && verified.session === session &&
    localStorage.getItem('edgeOperatorSession') === session && verified.identity.permissions.includes(permission)
}

// Permissions already enforced by operator_api.py; no role matrix on the IPC.
export function commandPermission(path: string): string | null {
  if (/^\/operator\/operations(?:\/[^/]+\/(?:confirm|finish))?\/?$/.test(path)) return 'inventory.move'
  if (/^\/operator\/(?:device-commands|simulation-recovery|simulation-check|simulation-stop|maintenance\/acknowledge)\/?$/.test(path)) return 'cabinet.control'
  return null
}
