// System Status
export interface SystemStatus {
  device_id?: string
  device_type?: string
  serial_connected: boolean
  simulation_online: boolean
  database_healthy: boolean
  server_synced: boolean
  last_sync_time?: string
}
