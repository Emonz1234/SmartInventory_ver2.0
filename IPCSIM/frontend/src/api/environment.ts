import apiClient from './client'

export const environmentAPI = {
  history: (hours = 24) => apiClient.get(`/environment/history`, { params: { hours } })
}
