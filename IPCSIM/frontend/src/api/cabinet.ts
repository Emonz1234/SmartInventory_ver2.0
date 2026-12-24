import apiClient from './client'

export const cabinetAPI = {
  list: () => apiClient.get('/cabinets'),
  getRacks: (cabinetId: number) => apiClient.get(`/cabinets/${cabinetId}/racks`)
}
