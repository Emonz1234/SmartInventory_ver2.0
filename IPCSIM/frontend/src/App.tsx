import { t as localeText } from "./i18n";
import { t as uiText, errorText, useLanguage, recordError } from './i18n';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { Alert, Box, CircularProgress, CssBaseline, Stack, ThemeProvider, Typography, createTheme } from '@mui/material'
import { FormEvent, useEffect, useMemo, useState } from 'react'
import { viVN, enUS } from '@mui/material/locale'
import { InventoryWorkspace } from './pages/InventoryWorkspace'
import { DeviceCabinets } from './pages/DeviceCabinets'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Layout } from '@components/Layout/Layout'
import { Dashboard, CabinetDetail, Transactions, Breakdown, Environment, Operation, System } from '@pages/index'
import api from '@api/client'
import { OperatorLogin } from '@components/OperatorLogin'
import { SimulationFaultMonitor } from '@components/SimulationFaultMonitor'
import { CommandApprovalDialog } from '@components/CommandApprovalDialog'
import { localPageAllowed, localHome } from './roleAccess'
import { acceptOperator, clearOperator, OPERATOR_INVALIDATED } from './operatorSession'

const OPERATOR_SESSION_KEY = 'edgeOperatorSession'
const OPERATOR_PERMISSIONS_KEY = 'edgeOperatorPermissions'
const OPERATOR_NAME_KEY = 'edgeOperatorName'

function clearSavedOperatorSession() {
  clearOperator()
  localStorage.removeItem(OPERATOR_SESSION_KEY)
  localStorage.removeItem(OPERATOR_PERMISSIONS_KEY)
  localStorage.removeItem(OPERATOR_NAME_KEY)
}

const queryClient = new QueryClient()

function clearAccountCache() {
  clearOperator()
  void queryClient.cancelQueries()
  queryClient.clear()
  // UI draft only; durable transactions and hardware state remain untouched.
  sessionStorage.removeItem('inventory-workflow')
}

const theme = createTheme({
  palette: {
    mode: 'light',
    primary: { main: '#087c78' },
    secondary: { main: '#ff4081' },
    background: { default: '#f4f7f9', paper: '#ffffff' },
    text: { primary: '#17343a', secondary: '#647a80' },
    divider: '#e0e8eb'
  },
  typography: {
    fontFamily: '"Segoe UI", "Roboto", "Arial", sans-serif',
    fontSize: 14,
    body2: { fontSize:15, lineHeight:1.5 },
    caption: { fontSize:14, lineHeight:1.5 },
    button: { fontSize:14 }
  },
  components: {
    MuiCardContent: { styleOverrides: { root: { padding: 16, '&:last-child': { paddingBottom: 16 } } } },
    MuiTablePagination: { styleOverrides: { toolbar: { minHeight: 44 } } },
    MuiCard: { defaultProps: { elevation: 0 }, styleOverrides: { root: { borderRadius: 16, border: '1px solid #e0e8eb' } } },
    MuiPaper: { styleOverrides: { rounded: { borderRadius: 12 } } },
    MuiTableCell: { styleOverrides: { root: { borderBottom: '1px solid #edf1f3', padding: '10px 14px', fontSize:15, lineHeight:1.5 }, head: { backgroundColor: '#f7fafb', color: '#647a80', fontWeight: 700, whiteSpace: 'normal', fontSize: 14 } } },
    MuiChip: { styleOverrides: { root: { borderRadius: 8, fontWeight: 600, fontSize:13, minHeight:28 } } },
    MuiOutlinedInput: { styleOverrides: { root: { borderRadius: 10 } } },
    MuiButton: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          minHeight: 36,
          borderRadius: 8,
          paddingLeft: 14,
          paddingRight: 14
        }
      }
    }
  }
})

function App() {
  const language = useLanguage();
  const localizedTheme = useMemo(() => createTheme(theme, language === 'vi' ? viVN : enUS), [language])
  const [authenticated, setAuthenticated] = useState(!!localStorage.getItem('token'))
  const [token, setToken] = useState('')
  const [operatorSession, setOperatorSession] = useState(() => localStorage.getItem(OPERATOR_SESSION_KEY) || '')
  const [operatorName, setOperatorName] = useState('')
  const [operatorPermissions, setOperatorPermissions] = useState<string[]>([])
  const [checkingSession, setCheckingSession] = useState(() => !!localStorage.getItem(OPERATOR_SESSION_KEY))
  const [operatorLogin, setOperatorLogin] = useState({ username: '', password: '' })
  const [operatorError, setOperatorError] = useState<any>('')
  const [operatorBusy, setOperatorBusy] = useState(false)
  const [sessionWarning, setSessionWarning] = useState('')

  useEffect(() => {
    if (!authenticated || !operatorSession) {
      setCheckingSession(false)
      return
    }
    let cancelled = false
    let inFlight = false
    let identitySignature = ''
    localStorage.removeItem(OPERATOR_PERMISSIONS_KEY)
    localStorage.removeItem(OPERATOR_NAME_KEY)
    setCheckingSession(true)
    const verify = () => {
      if (inFlight) return
      inFlight = true
      return api.get('/operator/session', { headers: { 'X-Operator-Session': operatorSession } })
      .then(({ data }) => {
        if (cancelled || localStorage.getItem(OPERATOR_SESSION_KEY) !== operatorSession) return
        const signature = JSON.stringify([data.id, data.username, data.permissions, data.roles])
        if (identitySignature && identitySignature !== signature) clearAccountCache()
        const identity = acceptOperator(operatorSession, data)
        identitySignature = signature
        setOperatorName(identity.username)
        setOperatorPermissions(identity.permissions)
        setSessionWarning('')
      })
      .catch((failure: any) => {
        if (cancelled) return
        clearAccountCache()
        setOperatorName('')
        setOperatorPermissions([])
        identitySignature = ''
        if (failure.response?.status === 403) {
          clearSavedOperatorSession()
          setOperatorSession('')
          setOperatorName('')
          setOperatorPermissions([])
          setOperatorError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.')
        } else {
          setSessionWarning("Chưa xác minh được phiên tại thiết bị. Kiểm tra kết nối tới IPC.")
        }
      })
      .finally(() => { inFlight = false; if (!cancelled) setCheckingSession(false) })
    }
    void verify()
    const timer = setInterval(verify, 5000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [authenticated, operatorSession])

  useEffect(() => {
    const invalidate = (event: Event) => {
      if ((event as CustomEvent).detail === operatorSession) expireOperatorSession()
    }
    const changed = (event: StorageEvent) => {
      if (event.key !== OPERATOR_SESSION_KEY && event.key !== null) return
      clearAccountCache()
      setOperatorName('')
      setOperatorPermissions([])
      const next = localStorage.getItem(OPERATOR_SESSION_KEY) || ''
      setCheckingSession(!!next)
      setOperatorSession(next)
    }
    window.addEventListener(OPERATOR_INVALIDATED, invalidate)
    window.addEventListener('storage', changed)
    return () => {
      window.removeEventListener(OPERATOR_INVALIDATED, invalidate)
      window.removeEventListener('storage', changed)
    }
  }, [operatorSession])

  async function submitOperatorLogin(event: FormEvent) {
    event.preventDefault()
    setOperatorBusy(true)
    setOperatorError('')
    try {
      if (!authenticated) {
        const base = (import.meta as any).env.VITE_EDGE_API_URL || '/api'
        const response = await fetch(base + '/system/health', { headers: { Authorization: `Bearer ${token}` } })
        if (!response.ok) {
          let detail = ''
          let responseData: any = {}
          try {
            responseData = await response.json()
            detail = responseData.detail || ''
          } catch {
          }
          if (response.status === 401) {
            localStorage.removeItem('token')
            setToken('')
            setAuthenticated(false)
          }
          throw recordError(Object.assign(new Error(detail || 'Edge API token không hợp lệ hoặc thiết bị chưa sẵn sàng.'), { response: { status: response.status, data: responseData } }))
        }
        localStorage.setItem('token', token)
        setAuthenticated(true)
      }
      const { data } = await api.post('/operator/login', operatorLogin)
      clearAccountCache()
      const identity = acceptOperator(data.session, data)
      localStorage.setItem(OPERATOR_SESSION_KEY, data.session)
      setOperatorSession(data.session)
      setOperatorName(identity.username)
      setOperatorPermissions(identity.permissions)
      setOperatorLogin({ username: operatorLogin.username, password: '' })
      setSessionWarning('')
    } catch (failure: any) {
      setOperatorError(failure || "Đăng nhập tại thiết bị thất bại; kiểm tra tài khoản đã đồng bộ về IPC.")
    } finally {
      setOperatorBusy(false)
    }
  }

  async function logoutOperator() {
    const previousSession = operatorSession
    clearAccountCache()
    clearSavedOperatorSession()
    setOperatorSession('')
    setOperatorName('')
    setOperatorPermissions([])
    setOperatorError('')
    try {
      await api.post('/operator/logout', {}, { headers: { 'X-Operator-Session': previousSession } })
    } catch {
      setSessionWarning('Không liên hệ được IPC để thu hồi phiên; dữ liệu đăng nhập cục bộ đã được xóa.')
    }
  }

  function expireOperatorSession() {
    clearAccountCache()
    clearSavedOperatorSession()
    setOperatorSession('')
    setOperatorName('')
    setOperatorPermissions([])
    setOperatorError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.')
  }
  if (checkingSession) return <ThemeProvider theme={localizedTheme}><CssBaseline /><Box sx={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', p: 2 }}><Stack alignItems="center" spacing={2}><CircularProgress /><Typography>{uiText("Đang xác minh phiên đăng nhập")}</Typography></Stack></Box></ThemeProvider>

  if (!authenticated || !operatorSession) return <ThemeProvider theme={localizedTheme}><CssBaseline />
    <OperatorLogin authenticated={authenticated} token={token} onTokenChange={setToken} login={operatorLogin} onLoginChange={setOperatorLogin} error={operatorError} busy={operatorBusy} onSubmit={submitOperatorLogin} />
  </ThemeProvider>

  const home = localHome(operatorPermissions)
  const guardPage = (path: string, element: React.ReactNode) => localPageAllowed(path, operatorPermissions) ? element : home ? <Navigate to={home} replace /> : <Alert severity="error">{localeText("Tài khoản chưa được cấp quyền. Liên hệ Admin và đồng bộ lại IPC.")}</Alert>

  return (
    <ThemeProvider theme={localizedTheme}>
      <CssBaseline />
      <QueryClientProvider client={queryClient}>
        <Router basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <SimulationFaultMonitor session={operatorSession} permissions={operatorPermissions} onSessionExpired={expireOperatorSession} />
          <CommandApprovalDialog session={operatorSession} permissions={operatorPermissions} onSessionExpired={expireOperatorSession} />
          <Layout operatorName={operatorName} permissions={operatorPermissions} onLogout={() => void logoutOperator()}>
            {sessionWarning && <Alert severity="warning" sx={{ mb: 2 }}>{errorText(sessionWarning)}</Alert>}
            <Routes>
              <Route path="/" element={guardPage('/', <Dashboard />)} />
              <Route path="/inventory" element={guardPage('/inventory', <InventoryWorkspace session={operatorSession} permissions={operatorPermissions} onSessionExpired={expireOperatorSession} />)} />
              <Route path="/cabinets" element={guardPage('/cabinets', <DeviceCabinets session={operatorSession} permissions={operatorPermissions} onSessionExpired={expireOperatorSession} />)} />
              <Route path="/cabinets/:id" element={guardPage('/cabinets/:id', <CabinetDetail session={operatorSession} permissions={operatorPermissions} onSessionExpired={expireOperatorSession} />)} />
              <Route path="/transactions" element={guardPage('/transactions', <Transactions session={operatorSession} onSessionExpired={expireOperatorSession} />)} />
              <Route path="/breakdown" element={guardPage('/breakdown', <Breakdown session={operatorSession} onSessionExpired={expireOperatorSession} />)} />
              <Route path="/environment" element={guardPage('/environment', <Environment />)} />
              <Route path="/operation" element={guardPage('/operation', <Operation />)} />
              <Route path="/logs" element={guardPage('/logs', <Navigate to="/breakdown" replace />)} />
              <Route path="/system" element={guardPage('/system', <System />)} />
              <Route path="/maintenance" element={guardPage('/maintenance', <System />)} />
              <Route path="*" element={guardPage('/', <Navigate to={home || '/'} replace />)} />
            </Routes>
          </Layout>
        </Router>
      </QueryClientProvider>
    </ThemeProvider>
  )
}

export default App
