import apiClient from './client'

export const environmentAPI = {
  // Without a rack: the newest sample of every rack. With one: its trend.
  history: (hours = 24, rackId?: number) => apiClient.get(`/environment/history`, { params: { hours, rack_id: rackId } })
}
