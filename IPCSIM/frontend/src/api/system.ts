import apiClient from './client'
import { SystemStatus } from '../types'

export const systemAPI = {
  getSystemHealth: () => apiClient.get<SystemStatus>('/system/health'),
  getOperationData: (limit?: number) => apiClient.get('/telemetry/operation', { params: { limit } })
}
