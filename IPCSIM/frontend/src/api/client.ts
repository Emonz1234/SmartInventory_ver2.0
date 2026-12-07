import axios from 'axios'
import { recordError } from '../i18n'
import { clearOperator, commandPermission, operatorCan, OPERATOR_INVALIDATED } from '../operatorSession'

// Use Vite proxy in development to avoid CORS and use absolute backend in production
const API_BASE_URL = (import.meta as any).env.VITE_EDGE_API_URL || '/api'

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json'
  }
})

// Request interceptor
apiClient.interceptors.request.use(
  (config) => {
    // Add auth token if available
    const token = localStorage.getItem('token')
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    const path = (config.url || '').split('?')[0]
    const savedSession = localStorage.getItem('edgeOperatorSession') || ''
    if (savedSession && !config.headers['X-Operator-Session']) config.headers['X-Operator-Session'] = savedSession
    const session = String(config.headers['X-Operator-Session'] || '')
    const permission = config.method?.toLowerCase() === 'post' ? commandPermission(path) : null
    // Recheck after asynchronous UI work and immediately before HTTP dispatch.
    // The backend independently validates the session and current snapshot.
    if (permission && !operatorCan(permission, session)) {
      return Promise.reject(new Error('Operator permission has not been verified for this action'))
    }
    return config
  },
  (error) => Promise.reject(error)
)

// Response interceptor
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    // Error diagnostics must not retain Axios config/request bodies containing
    // the edge token, operator token or the login password.
    const detail = error.response?.data?.detail
    const safeDetail = typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map((item: any) => ({ loc: item.loc, msg: item.msg, type: item.type })) : 'Edge request failed'
    const failure = Object.assign(new Error('Edge request failed'), {
      code: error.code,
      response: error.response ? { status: error.response.status, data: { detail: safeDetail } } : undefined,
    })
    recordError(failure)
    if (error.response?.status === 401 && error.response?.data?.detail === 'Edge API token required') {
      localStorage.removeItem('token')
      localStorage.removeItem('edgeOperatorSession')
      localStorage.removeItem('edgeOperatorPermissions')
      localStorage.removeItem('edgeOperatorName')
      clearOperator()
      window.location.href = import.meta.env.BASE_URL
    }
    const rejectedSession = String(error.config?.headers?.['X-Operator-Session'] || '')
    const sessionRejected = /session|account|sign in/i.test(String(error.response?.data?.detail || ''))
    if (error.response?.status === 403 && sessionRejected && rejectedSession && rejectedSession === localStorage.getItem('edgeOperatorSession')) {
      clearOperator()
      window.dispatchEvent(new CustomEvent(OPERATOR_INVALIDATED, { detail: rejectedSession }))
    }
    return Promise.reject(failure)
  }
)

export default apiClient
