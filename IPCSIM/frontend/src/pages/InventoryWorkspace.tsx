import { formatNumber as displayNumber } from "../i18n";
import { t as localeTemplate } from "../i18n";
import { t as localeText } from "../i18n";
import { TablePageMenu, useTablePage } from '@components/TablePageMenu'
import { t as uiText, getLanguage, errorText, statusText, useLanguage, LanguageSelector } from '../i18n';
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, Divider, Drawer, FormControl, IconButton,
  InputAdornment, InputLabel, MenuItem, Paper, Select, Skeleton, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
  ToggleButton, ToggleButtonGroup, Tooltip, Typography, LinearProgress
} from '@mui/material'
import { ExpandMore, Add, Close, InfoOutlined, Inventory2, LocationOn, Remove, Search, Tune, Refresh, WarningAmberOutlined, ScaleOutlined } from '@mui/icons-material'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@api/client'
import { cabinetAPI } from '@api/cabinet'
import { PageHeader } from '@components/PageHeader'
import { MaintenanceNotice } from '@components/MaintenanceNotice'

interface InventoryWorkspaceProps {
  session: string
  permissions: string[]
  onSessionExpired: () => void
}

type OperationKind = 'PICK' | 'PUT'
type ViewMode = 'product' | 'location'

const unavailableStatuses = ['BUSY', 'MOVING', 'OPENING', 'CLOSING', 'VENTILATING', 'OFFLINE', 'FAULT', 'ERROR', 'BREAKDOWN', 'STOPPED', 'RECOVERING', 'UNKNOWN']

function makeKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), value => value.toString(16).padStart(2, '0')).join('')
}

function statusLabel(status: string) {
  return statusText(status || 'UNKNOWN')
}

function statusColor(status: string): 'success' | 'warning' | 'error' | 'default' {
  const normalized = status.toUpperCase()
  if (['READY', 'AVAILABLE', 'ACTIVE', 'CLOSED', 'OPEN', 'SYNCED'].includes(normalized)) return 'success'
  if (['FULL', 'BUSY', 'MOVING', 'PENDING', 'LOW STOCK'].includes(normalized)) return 'warning'
  if (['OFFLINE', 'FAULT', 'ERROR', 'BREAKDOWN', 'OUT OF STOCK'].includes(normalized)) return 'error'
  return 'default'
}

function LocationStatus({ status }: { status: string }) {
  useLanguage();
  const label = ({ READY: 'Sẵn sàng', AVAILABLE: 'Sẵn sàng', FULL: 'Đầy', EMPTY: 'Trống', BUSY: 'Đang bận', MOVING: 'Đang di chuyển', OFFLINE: 'Mất kết nối', FAULT: 'Có lỗi', ERROR: 'Có lỗi', BREAKDOWN: 'Có lỗi' } as Record<string, string>)[status] || statusLabel(status)
  return <Chip className="inventory-status-chip" size="small" label={uiText(label)} color={statusColor(status)} variant="outlined" />
}

function stockStatus(quantity: number, minimum: number) {
  if (quantity <= 0) return { label: 'Out of stock', color: 'error' as const }
  if (minimum > 0 && quantity < minimum) return { label: 'Low stock', color: 'warning' as const }
  return { label: 'Available', color: 'success' as const }
}

function isCabinetActive(cabinet: any) {
  if (typeof cabinet?.inventory_ready === 'boolean') return cabinet.inventory_ready
  const mechanical = cabinet?.mechanical
  return String(cabinet?.status || '').toUpperCase() === 'ACTIVE' && (!mechanical ||
    mechanical.online && ['IDLE', 'OPEN', 'VENTILATED'].includes(mechanical.system_state) &&
    !mechanical.fault_context && !mechanical.active_command_id && !mechanical.command_pending)
}

function availableQuantity(item: any, cabinetById?: Map<number, any>) {
  return (item.locations || [])
    .filter((location: any) => {
      const cabinet = cabinetById?.get(Number(location.cabinet.id)) || location.cabinet
      return isCabinetActive(cabinet) && !unavailableStatuses.includes(location.status)
    })
    .reduce((total: number, location: any) => total + location.quantity, 0)
}

function cabinetLabel(cabinet: any) {
  if (cabinet.cabinet_index) return localeTemplate("Cabinet {0}", String(cabinet.cabinet_index).padStart(2, '0'))
  const name = String(cabinet.cabinet_name || '').trim()
  if (name && !/^cabinet$/i.test(name)) return name
  const code = String(cabinet.cabinet_code || '')
  const number = code.match(/(?:SIM[-_ ]?)?C(\d+)$/i)?.[1]
  return uiText('Cabinet {0}', number || code || cabinet.id)
}

function rackLabel(rack: any) {
  if (rack.rack_index) return localeTemplate("Rack {0}", String(rack.rack_index).padStart(2, '0'))
  return rack.rack_name || localeTemplate("Rack {0}", rack.rack_code)
}

function cabinetRackLabel(location: any) {
  return `${cabinetLabel(location.cabinet)} · ${rackLabel(location.rack)}`
}

const compareLocations = (a: any, b: any) => Number(a.cabinet.cabinet_index || a.cabinet.id) - Number(b.cabinet.cabinet_index || b.cabinet.id)
  || Number(a.rack.rack_index || a.rack.id) - Number(b.rack.rack_index || b.rack.id) || Number(a.bin.id) - Number(b.bin.id)

// Default order: cabinet, then rack of the first stocked location; products without stock go last.
const compareItems = (a: any, b: any) => Number(!a.locations.length) - Number(!b.locations.length)
  || (a.locations.length ? compareLocations(a.locations[0], b.locations[0]) : 0)
  || String(a.item_name).localeCompare(String(b.item_name), undefined, { numeric: true })

export const InventoryWorkspace = ({ session, permissions, onSessionExpired }: InventoryWorkspaceProps) => {
  useLanguage();
  const queryClient = useQueryClient()
  const canOperate = permissions.includes('inventory.move')
  const headers = { 'X-Operator-Session': session }
  const requestKeys = useRef(new Map<string, string>())
  const [view, setView] = useState<ViewMode>('product')
  const [search, setSearch] = useState('')
  const [cabinetFilter, setCabinetFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [stockFilter, setStockFilter] = useState('all')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [selectedItem, setSelectedItem] = useState<any | null>(null)
  const [operationItem, setOperationItem] = useState<any | null>(null)
  const [operationKind, setOperationKind] = useState<OperationKind>('PICK')
  const [operationQuantity, setOperationQuantity] = useState(1)
  const [operationLocation, setOperationLocation] = useState('auto')
  const [operationPlan, setOperationPlan] = useState<any[]>([])
  const [planIndex, setPlanIndex] = useState(0)
  const [activeOperationId, setActiveOperationId] = useState('')
  const [operationPhase, setOperationPhase] = useState<'preview' | 'sending' | 'awaiting' | 'closing' | 'decision' | 'done' | 'failed'>('preview')
  const [operationNote, setOperationNote] = useState('')
  const [error, setError] = useState<any>('')
  const [notice, setNotice] = useState('')
  const actionBusy = useRef(false)
  const [busy, setBusy] = useState(false)
  const liveHealth = useQuery<any>({ queryKey: ['cabinet-operation-health'], enabled: false })
  const mechanicalStates: any[] = liveHealth.data?.simulation_states || []
  // An idle offline cabinet must not block inventory in a connected cabinet.
  // An interrupted command still owns a workflow and requires reconciliation.
  const physicalFault = typeof liveHealth.data?.inventory_blocked === 'boolean' ? liveHealth.data.inventory_blocked : mechanicalStates.some(entry => entry.fault_context &&
    ['ERROR', 'RECOVERING', 'STOPPED', 'COMMUNICATION_LOST'].includes(entry.system_state) &&
    (entry.fault_context.error_code !== 'COMMUNICATION_LOST' ||
      entry.active_rack || entry.active_command_id || entry.current_command || entry.fault_context.command_id))

  const inventoryQuery = useQuery({
    queryKey: ['inventory-workspace'],
    queryFn: async () => {
      const [snapshotResponse, cabinetResponse] = await Promise.all([api.get('/device/snapshot'), cabinetAPI.list()])
      const cabinets = cabinetResponse.data || []
      const racksByCabinet = await Promise.all(cabinets.map(async (cabinet: any) => {
        const response = await cabinetAPI.getRacks(Number(cabinet.id))
        return (response.data || []).map((rack: any) => ({ ...rack, cabinet_id: Number(cabinet.id) }))
      }))
      return { snapshot: snapshotResponse.data, cabinets, racks: racksByCabinet.flat() }
    },
    refetchInterval: 3000,
    retry: false
  })
  const state = inventoryQuery.data?.snapshot || {}
  const health = state.health || {}
  const records: any[] = state.records || []
  const ofKind = (kind: string) => records.filter(record => record.kind === kind).map(record => record.data)
  const items = ofKind('item')
  const cabinets: any[] = inventoryQuery.data?.cabinets?.length ? inventoryQuery.data.cabinets : ofKind('cabinet')
  const racks: any[] = inventoryQuery.data?.racks?.length ? inventoryQuery.data.racks : ofKind('rack')
  const shelves = ofKind('shelf')
  const bins = ofKind('bin')
  const stocks = ofKind('stock')
  const stockByItemBin = useMemo(() => new Map(stocks.map(stock => [`${stock.item_id}:${stock.bin_id}`, Number(stock.quantity || 0)])), [stocks])
  const rackById = useMemo(() => new Map(racks.map(rack => [Number(rack.id), rack])), [racks])
  const cabinetById = useMemo(() => new Map(cabinets.map((cabinet: any) => [Number(cabinet.id), cabinet])), [cabinets])
  const locations = useMemo(() => bins.flatMap(bin => {
    const shelf = shelves.find(row => Number(row.id) === Number(bin.shelf_id))
    const rack = shelf && (rackById.get(Number(shelf.rack_id)) || racks.find(row => Number(row.id) === Number(shelf.rack_id)))
    const cabinet = rack && (cabinetById.get(Number(rack.cabinet_id)) || cabinets.find((row: any) => Number(row.id) === Number(rack.cabinet_id)))
    if (!shelf || !rack || !cabinet) return []
    const mechanical = cabinet.mechanical
    const status = cabinet.availability_status || (mechanical ? !mechanical.online ? 'OFFLINE' : mechanical.fault_context ? 'FAULT' :
      mechanical.active_command_id || mechanical.command_pending ? 'MOVING' :
      ['IDLE', 'OPEN', 'VENTILATED'].includes(mechanical.system_state) ? 'READY' : mechanical.system_state :
      String(rack.status || rack.state || 'READY').toUpperCase())
    return [{ bin, shelf, rack, cabinet, status, quantityFor: (itemId: number) => stockByItemBin.get(`${itemId}:${bin.id}`) || 0 }]
  }).sort(compareLocations), [bins, shelves, racks, cabinets, rackById, cabinetById])
  const itemRows = useMemo(() => items.map(item => {
    const itemLocations = locations.map(location => ({ ...location, quantity: stockByItemBin.get(`${item.id}:${location.bin.id}`) || 0 })).filter(location => location.quantity > 0)
    const total = itemLocations.reduce((sum, location) => sum + location.quantity, 0)
    const row = { ...item, locations: itemLocations, total, stock: stockStatus(total, Number(item.min_qty || 0)) }
    const putReady = locations.some(location => isCabinetActive(location.cabinet) && !unavailableStatuses.includes(location.status) && location.status !== 'FULL' &&
      Number(location.bin.capacity || 0) > Number(stockByItemBin.get(`${item.id}:${location.bin.id}`) || 0))
    const available = availableQuantity(row, cabinetById)
    return { ...row, available, transactionReady: item.is_active !== false && !physicalFault && !liveHealth.isError && (available > 0 || putReady) }
  }), [items, locations, stockByItemBin, cabinetById, physicalFault, liveHealth.isError])
  const categories = Array.from(new Set(items.map(item => item.category).filter(Boolean)))
  const selectedTransactionReady = itemRows.some(item => item.id === selectedItem?.id && item.transactionReady)
  const transactionBlockedReason = !selectedItem || selectedTransactionReady ? '' : physicalFault ? 'Thiết bị đang có lỗi. Xử lý tại trang Sự cố & bảo trì trước khi nhập, xuất hàng.'
    : liveHealth.isError ? 'Mất liên lạc với IPC. Kiểm tra kết nối rồi thử lại.'
      : 'Chưa có tủ sẵn sàng. Kiểm tra kết nối thiết bị hoặc chờ lệnh hiện tại hoàn tất.'
  const visibleItems = itemRows.filter(item => {
    const text = `${item.item_name} ${item.item_code} ${item.barcode || item.item_barcode || ''}`.toLowerCase()
    return (!search || text.includes(search.trim().toLowerCase()))
      && (categoryFilter === 'all' || item.category === categoryFilter)
      && (stockFilter === 'all' || item.stock.label === stockFilter)
      && (cabinetFilter === 'all' || item.locations.some((location: any) => String(location.cabinet.id) === cabinetFilter))
  }).sort(compareItems)
  const visibleLocations = locations.filter(location => {
    const text = `${cabinetLabel(location.cabinet)} ${rackLabel(location.rack)} ${location.bin.bin_code}`.toLowerCase()
    return (!search || text.includes(search.trim().toLowerCase()))
      && (cabinetFilter === 'all' || String(location.cabinet.id) === cabinetFilter)
  })
  const hasActivePutLocation = locations.some(location => {
    const cabinet = cabinetById.get(Number(location.cabinet.id)) || location.cabinet
    return isCabinetActive(cabinet) && !unavailableStatuses.includes(location.status) && location.status !== 'FULL'
  })
  const operations = useQuery({
    queryKey: ['inventory-operations', session],
    queryFn: async () => (await api.get('/operator/operations', { headers })).data,
    refetchInterval: 1000, retry: false
  })
  const activeOperation = { ...operations, data: (operations.data || []).find((entry: any) => entry.id === activeOperationId) ||
    (operations.data || []).find((entry: any) => !['COMPLETED', 'FAILED', 'CANCELLED'].includes(entry.operation_status)) }
  useEffect(() => {
    const row = activeOperation.data
    if (!row || operationItem || !items.length || !locations.length) return
    const item = items.find(entry => entry.id === row.product_id)
    const target = locations.find(entry => entry.bin.id === row.location_id)
    if (!item || !target) return
    let draft: any = null
    try { draft = JSON.parse(sessionStorage.getItem('inventory-workflow') || 'null') } catch { /* Recover from the backend journal if the draft is unavailable. */ }
    const matches = draft?.itemId === row.product_id && draft?.kind === row.operation_type &&
      (draft?.activeId === row.id || (draft?.keys || []).some((entry: any) => entry[1] === row.request_key))
    const restoredPlan = matches ? draft.steps.map((step: any) => ({ location: locations.find(entry => entry.bin.id === step.binId), quantity: step.quantity })).filter((step: any) => step.location) : []
    const restoredIndex = restoredPlan.findIndex((step: any) => step.location.bin.id === row.location_id)
    if (matches) requestKeys.current = new Map(draft.keys || [])
    setOperationItem(item); setOperationKind(row.operation_type); setOperationQuantity(matches ? draft.quantity : row.quantity)
    setOperationPlan(restoredIndex >= 0 ? restoredPlan : [{ location: target, quantity: row.quantity }]); setPlanIndex(Math.max(0, restoredIndex))
    setActiveOperationId(row.id); setOperationNote(row.note || '')
    setOperationPhase(row.operation_confirmed ? row.phase === 'DECISION' ? 'decision' : 'closing' : 'sending')
  }, [operations.data, inventoryQuery.data])
  useEffect(() => {
    if (!operationItem || !operationPlan.length || operationPhase === 'preview') return
    sessionStorage.setItem('inventory-workflow', JSON.stringify({ itemId: operationItem.id, kind: operationKind,
      quantity: operationQuantity, activeId: activeOperationId, index: planIndex, keys: [...requestKeys.current],
      steps: operationPlan.map(step => ({ binId: step.location.bin.id, quantity: step.quantity })) }))
  }, [operationItem, operationKind, operationQuantity, operationPlan, planIndex, activeOperationId, operationPhase])

  const locationName = (location: any) => `${cabinetRackLabel(location)} / ${location.bin.bin_code}`
  const openItem = (item: any) => { setSelectedItem(item); setError('') }
  const openOperation = (item: any, kind: OperationKind) => {
    if (!canOperate) return
    if (!itemRows.find(row => row.id === item.id)?.transactionReady) return
    if (physicalFault || actionBusy.current || activeOperation.data && !['COMPLETED','FAILED','CANCELLED'].includes(activeOperation.data.operation_status)) return
    requestKeys.current.clear()
    setSelectedItem(null)
    setOperationItem(item); setOperationKind(kind); setOperationQuantity(1); setOperationLocation('auto'); setOperationPlan([]); setPlanIndex(0); setActiveOperationId(''); setOperationPhase('preview'); setOperationNote(''); setError('')
  }
  const buildPlan = () => {
    if (!operationItem || !Number.isInteger(operationQuantity) || operationQuantity < 1) return
    const candidates = locations.filter(location => {
      const cabinet = cabinetById.get(Number(location.cabinet.id)) || location.cabinet
      return isCabinetActive(cabinet) && !unavailableStatuses.includes(location.status) && !(operationKind === 'PUT' && location.status === 'FULL')
    })
      .filter(location => operationKind === 'PICK' ? (stockByItemBin.get(`${operationItem.id}:${location.bin.id}`) || 0) > 0 : true)
      .filter(location => operationLocation === 'auto' || String(location.bin.id) === operationLocation)
      .sort((a, b) => operationKind === 'PICK' ? (stockByItemBin.get(`${operationItem.id}:${b.bin.id}`) || 0) - (stockByItemBin.get(`${operationItem.id}:${a.bin.id}`) || 0) : 0)
    let remaining = operationQuantity
    const plan: any[] = []
    for (const location of candidates) {
      const current = stockByItemBin.get(`${operationItem.id}:${location.bin.id}`) || 0
      const occupied = stocks.reduce((sum, stock) => Number(stock.bin_id) === Number(location.bin.id) ? sum + Number(stock.quantity || 0) : sum, 0)
      const capacity = Number(location.bin.capacity || 0)
      // Every product counts against the bin; no configured capacity means unlimited, as in the edge service.
      const available = operationKind === 'PICK' ? current : capacity ? Math.max(capacity - occupied, 0) : remaining
      const amount = Math.min(remaining, available)
      if (amount <= 0) continue
      plan.push({ location, quantity: amount, current, after: operationKind === 'PICK' ? current - amount : current + amount })
      remaining -= amount
      if (!remaining) break
    }
    setOperationPlan(plan)
    setError(remaining ? `Không đủ vị trí khả dụng cho ${remaining} đơn vị.` : '')
  }
  const submitPlanStep = async (index: number, plan = operationPlan) => {
    if (!canOperate) return
    const step = plan[index]
    if (!step || !operationItem || actionBusy.current || physicalFault) return
    actionBusy.current = true; setBusy(true)
    const currentCabinet = cabinetById.get(Number(step.location.cabinet.id)) || step.location.cabinet
    if (!isCabinetActive(currentCabinet)) {
      setError('Tủ không còn active. Hãy chọn vị trí thuộc một tủ đang active.')
      setOperationPhase('preview')
      setOperationPlan([])
      actionBusy.current = false; setBusy(false)
      return
    }
    setOperationPhase('sending'); setError('')
    try {
      const actionKey = String(index)
      const requestKey = requestKeys.current.get(actionKey) || makeKey()
      requestKeys.current.set(actionKey, requestKey)
      const response = await api.post('/operator/operations', { rack_id: Number(step.location.rack.id), bin_id: Number(step.location.bin.id), item_id: Number(operationItem.id), kind: operationKind, quantity: step.quantity, request_key: requestKey }, { headers })
      setActiveOperationId(String(response.data.id))
      await operations.refetch()
    } catch (failure: any) {
      if (failure.response?.status === 403) onSessionExpired()
      setError(failure || 'Không tạo được operation.')
      setOperationPhase('failed')
      await operations.refetch()
    } finally { actionBusy.current = false; setBusy(false) }
  }
  useEffect(() => {
    const row = activeOperation.data
    if (!row || !operationItem) return
    if (!activeOperationId) setActiveOperationId(row.id)
    if (row.operation_status === 'AWAITING_CONFIRMATION') setOperationPhase('awaiting')
    else if (row.operation_status === 'CONFIRMED') setOperationPhase('decision')
    else if (row.operation_status === 'EXECUTING') setOperationPhase(['CLOSE', 'HOME', 'RECOVERY_HOME'].includes(row.phase) ? 'closing' : 'sending')
    else if (row.operation_status === 'UNCERTAIN') setOperationPhase('failed')
    else if (['CANCELLED','FAILED'].includes(row.operation_status)) setOperationPhase('failed')
    else if (row.operation_status === 'COMPLETED') setOperationPhase('done')
  }, [operations.data, operationItem, activeOperationId])
  const confirmOperation = async (success: boolean) => {
    if (!canOperate) return
    if (!activeOperationId || !operationNote.trim() || actionBusy.current || physicalFault) return
    actionBusy.current = true; setBusy(true); setError('')
    try {
      await api.post(`/operator/operations/${activeOperationId}/confirm`, { success, note: operationNote, decision_pending: true }, { headers })
      setOperationPhase(success ? 'decision' : 'failed')
      await operations.refetch()
      void queryClient.invalidateQueries({ queryKey: ['inventory-workspace'] })
    } catch (failure: any) {
      if (failure.response?.status === 403) onSessionExpired()
      setError(failure)
    } finally { actionBusy.current = false; setBusy(false) }
  }
  const finishOperation = async (keepOpen: boolean) => {
    if (!canOperate) return
    if (!activeOperationId || actionBusy.current || physicalFault) return
    actionBusy.current = true; setBusy(true); setError('')
    try {
      await api.post(`/operator/operations/${activeOperationId}/finish`, { action: keepOpen ? 'KEEP_OPEN' : 'CLOSE' }, { headers })
      setOperationPhase(keepOpen ? 'done' : 'closing')
      await operations.refetch()
    } catch (failure: any) {
      if (failure.response?.status === 403) onSessionExpired()
      setError(failure)
    } finally { actionBusy.current = false; setBusy(false) }
  }
  const continuePlan = () => {
    const nextIndex = planIndex + 1
    if (nextIndex >= operationPlan.length) return
    setPlanIndex(nextIndex); setOperationNote(''); setActiveOperationId('')
    void submitPlanStep(nextIndex)
  }
  const closeOperation = () => { if (!['sending', 'awaiting', 'closing', 'decision'].includes(operationPhase) && !busy) { sessionStorage.removeItem('inventory-workflow'); setOperationItem(null); setOperationPlan([]); setActiveOperationId('') } }
  const pendingTransactions = Number(health.pending_transactions || 0)
  const totalQuantity = itemRows.reduce((sum, item) => sum + item.total, 0)
  const lowStockCount = itemRows.filter(item => item.stock.label === 'Low stock').length
  const currentPlanStep = operationPlan[planIndex]
  const nextPlanStep = operationPlan[planIndex + 1]
  const canKeepOpen = !nextPlanStep || Number(currentPlanStep?.location.rack.id) === Number(nextPlanStep.location.rack.id)

  const extraFilters = Number(categoryFilter !== 'all') + Number(stockFilter !== 'all')
  const pageFilterKey = JSON.stringify([view, search, cabinetFilter, categoryFilter, stockFilter])
  const paging = useTablePage(visibleItems.length, pageFilterKey)
  const locationCabinets = cabinets.filter(cabinet => (cabinetFilter === 'all' || String(cabinet.id) === cabinetFilter)
    && (visibleLocations.some(location => String(location.cabinet.id) === String(cabinet.id)) || !search))
    .sort((a, b) => cabinetLabel(a).localeCompare(cabinetLabel(b), undefined, { numeric: true }) || Number(a.id) - Number(b.id))
  const locationCabinetIds = locationCabinets.map(cabinet => String(cabinet.id))
  const cabinetPaging = useTablePage(locationCabinetIds.length, pageFilterKey, 1)
  const displayedCabinetIds = new Set(cabinetPaging.slice(locationCabinetIds))
  return <Stack className="inventory-workspace" spacing={1.5}>
    <PageHeader title={uiText("Kho hàng")} description={uiText("Tìm sản phẩm, kiểm tra tồn kho và vị trí lưu trữ. Mở chi tiết sản phẩm để nhập hoặc xuất hàng.")} action={<Button variant="outlined" startIcon={<Refresh />} disabled={inventoryQuery.isFetching} onClick={() => void inventoryQuery.refetch()}>{uiText("Làm mới")}</Button>} />
    <MaintenanceNotice />
    {mechanicalStates.some(entry => entry.active_rack) && <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
      {mechanicalStates.filter(entry => entry.active_rack).map(entry => <Chip key={entry.cabinet_index}
        color={entry.online && !liveHealth.isError && entry.system_state === 'OPEN' ? 'success' : 'warning'}
        label={localeTemplate("Cabinet {0} · {1} · Rack {2}", String(entry.cabinet_index).padStart(2, '0'), entry.online && !liveHealth.isError ? entry.system_state : uiText('Unknown status'), (entry.active_rack-1)%6+1)} />)}
    </Stack>}
    <Box className="inventory-summary" aria-label={uiText("Tổng quan kho hàng")}>
      <SummaryMetric label={uiText("Số loại sản phẩm")} value={inventoryQuery.isLoading || inventoryQuery.isError ? '—' : itemRows.length} icon={<Inventory2 />} />
      <SummaryMetric label={uiText("Tổng số lượng")} value={inventoryQuery.isLoading || inventoryQuery.isError ? '—' : totalQuantity} icon={<ScaleOutlined />} />
      <SummaryMetric label={uiText("Sản phẩm sắp hết")} value={inventoryQuery.isLoading || inventoryQuery.isError ? '—' : lowStockCount} icon={<WarningAmberOutlined />} />
      <SummaryMetric label={uiText("Vị trí lưu trữ")} value={inventoryQuery.isLoading || inventoryQuery.isError ? '—' : locations.length} icon={<LocationOn />} />
    </Box>
    <Paper className="inventory-toolbar" variant="outlined">
      <Box className="inventory-toolbar-heading">
        <TextField
          className="inventory-search"
          size="small"
          label={view === 'product' ? uiText('Tìm sản phẩm / SKU / mã vạch') : uiText('Tìm tủ / rack / ô chứa')}
          value={search}
          onChange={event => setSearch(event.target.value)}
          InputProps={{ startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }}
        />
        <FormControl className="inventory-cabinet-filter" size="small"><InputLabel>{uiText("Nhóm tủ")}</InputLabel><Select value={cabinetFilter} label={uiText("Nhóm tủ")} onChange={event => { setCabinetFilter(event.target.value) }}><MenuItem value="all">{uiText("Tất cả tủ")}</MenuItem>{cabinets.map((cabinet: any) => <MenuItem key={cabinet.id} value={String(cabinet.id)}>{cabinetLabel(cabinet)}</MenuItem>)}</Select></FormControl>
        <ToggleButtonGroup className="inventory-view-toggle" exclusive value={view} onChange={(_, value: ViewMode | null) => { if (value && value !== view) { setView(value); setSearch('') } }} size="small" aria-label={uiText("Chế độ xem kho")}>
          <ToggleButton value="product">{uiText("Sản phẩm")}</ToggleButton>
          <ToggleButton value="location">{uiText("Location")}</ToggleButton>
        </ToggleButtonGroup>
        {view === 'product' && <Button className="inventory-filter-toggle" size="small" variant="outlined" startIcon={<Tune />} aria-expanded={filtersOpen} onClick={() => setFiltersOpen(value => !value)}>{uiText("Bộ lọc")}{extraFilters ? ` · ${extraFilters}` : ''}</Button>}
        {(!!search || cabinetFilter !== 'all' || view === 'product' && extraFilters > 0) && <Button size="small" onClick={() => { setSearch(''); setCabinetFilter('all'); setCategoryFilter('all'); setStockFilter('all') }}>{uiText("Xóa bộ lọc")}</Button>}
      </Box>
      {filtersOpen && view === 'product' && <Box className="inventory-filters">
        <FormControl size="small"><InputLabel>{uiText("Danh mục")}</InputLabel><Select value={categoryFilter} label={uiText("Danh mục")} onChange={event => setCategoryFilter(event.target.value)}><MenuItem value="all">{uiText("Tất cả danh mục")}</MenuItem>{categories.map(category => <MenuItem key={category} value={category}>{category}</MenuItem>)}</Select></FormControl>
        <FormControl size="small"><InputLabel>{uiText("Tồn kho")}</InputLabel><Select value={stockFilter} label={uiText("Tồn kho")} onChange={event => setStockFilter(event.target.value)}><MenuItem value="all">{uiText("Tất cả trạng thái")}</MenuItem><MenuItem value="Available">{uiText("Còn hàng")}</MenuItem><MenuItem value="Low stock">{uiText("Sắp hết hàng")}</MenuItem><MenuItem value="Out of stock">{uiText("Hết hàng")}</MenuItem></Select></FormControl>
      </Box>}
    </Paper>

    {inventoryQuery.data && !health.server_online && <Alert className="inventory-alert" severity="info">{uiText("Máy chủ mất kết nối · Vận hành tại thiết bị")} {health.local_operation_available ? uiText('available') : uiText('unavailable')} · {pendingTransactions} {uiText("giao dịch chờ đồng bộ")}</Alert>}
    {error && <Alert className="inventory-alert" severity="error" onClose={() => setError('')}>{errorText(error)}</Alert>}
    {notice && <Alert className="inventory-alert" severity="success" onClose={() => setNotice('')}>{uiText(notice)}</Alert>}
    {inventoryQuery.isError && <Alert className="inventory-alert" severity="error" action={<Button color="inherit" size="small" onClick={() => void inventoryQuery.refetch()}>{uiText("Thử lại")}</Button>}>{uiText("Không tải được dữ liệu kho hàng hoặc cấu trúc tủ. Vui lòng thử lại.")}</Alert>}

    {(inventoryQuery.data || inventoryQuery.isLoading) && <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" useFlexGap spacing={1}><Typography variant="h6" fontWeight={700}>{view === 'product' ? uiText('Danh sách sản phẩm') : uiText('Vị trí trong kho')}</Typography>{view === 'product' ? <TablePageMenu {...paging.controls} /> : <TablePageMenu {...cabinetPaging.controls} rowsPerPageOptions={[1, 3, 5]} labelRowsPerPage={uiText('Cabinets per page:')} />}</Stack>}
    {inventoryQuery.isLoading
      ? <Paper variant="outlined" sx={{ p: 2 }}>{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} height={44} />)}</Paper>
      : !inventoryQuery.data ? null
      : view === 'product'
        ? <ProductView items={paging.slice(visibleItems)} onSelect={openItem} />
        : <LocationView cabinets={locationCabinets.filter(cabinet => displayedCabinetIds.has(String(cabinet.id)))} racks={racks} allLocations={visibleLocations} locations={visibleLocations.filter(location => displayedCabinetIds.has(String(location.cabinet.id)))} stockByItemBin={stockByItemBin} items={items} locationName={locationName} onSelect={location => {
          const item = itemRows.find(row => row.locations.some((candidate: any) => candidate.bin.id === location.bin.id))
          if (item) openItem(item)
        }} />}

    <Drawer anchor="right" sx={{ zIndex: theme => theme.zIndex.drawer + 2 }} open={!!selectedItem} onClose={() => setSelectedItem(null)} PaperProps={{ className: 'inventory-detail-drawer' }}>
      {selectedItem && <Box className="inventory-detail-shell">
        <Box className="inventory-detail-heading"><LanguageSelector />
          <Box className="inventory-detail-title">
            <Typography variant="overline">{uiText("Chi tiết sản phẩm")}</Typography>
            <Typography component="h2" className="inventory-detail-name">{selectedItem.item_name}</Typography>
            <Typography className="inventory-detail-sku">{localeText("SKU")}{" "}{selectedItem.item_code}</Typography>
          </Box>
          <IconButton aria-label={uiText("Đóng chi tiết sản phẩm")} onClick={() => setSelectedItem(null)}><Close /></IconButton>
        </Box>
        <Box className="inventory-detail-scroll">
          <Box className="inventory-detail-identifiers">
            <Box><Typography variant="caption">{uiText("Mã vạch")}</Typography><Typography>{((selectedItem.barcode || selectedItem.item_barcode) || '—')}</Typography></Box>
            <Box><Typography variant="caption">{uiText("Danh mục")}</Typography><Typography>{(selectedItem.category || uiText('Chưa phân loại'))}</Typography></Box>
          </Box>
          <Box className="inventory-detail-quantities">
            <Box><Typography variant="caption">{uiText("Tổng số lượng")}</Typography><Typography className="inventory-detail-value">{displayNumber(selectedItem.total)} <small>{(selectedItem.unit || '')}</small></Typography></Box>
            <Box><Typography variant="caption">{uiText("Có thể xuất")}</Typography><Typography className="inventory-detail-value">{availableQuantity(selectedItem, cabinetById)} <small>{(selectedItem.unit || '')}</small></Typography></Box>
            <LocationStatus status={selectedItem.stock.label.toUpperCase()} />
          </Box>
          <Divider />
          <Box className="inventory-detail-locations-heading">
            <Box><Typography component="h3">{uiText("Vị trí lưu trữ")}</Typography><Typography variant="caption">{displayNumber(selectedItem.locations.length)} {uiText("vị trí lưu trữ")}</Typography></Box>
            <LocationOn fontSize="small" />
          </Box>
          {selectedItem.locations.length
            ? <Stack className="inventory-detail-locations" spacing={1}>
              {selectedItem.locations.map((location: any) => <Paper className="inventory-location-card" variant="outlined" key={location.bin.id}>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
                  <Box className="inventory-location-card-title">
                    <Typography className="inventory-location-path">{cabinetRackLabel(location)}</Typography>
                    <Typography variant="caption">{location.bin.bin_code}</Typography>
                  </Box>
                  <Stack spacing={0.5} alignItems="flex-end"><LocationStatus status={location.status} /><LocationStatus status={isCabinetActive(cabinetById.get(Number(location.cabinet.id)) || location.cabinet) ? 'ACTIVE' : 'OFFLINE'} /></Stack>
                </Stack>
                <Box className="inventory-location-facts">
                  <Box><Typography variant="caption">{uiText("Số lượng")}</Typography><Typography>{displayNumber(location.quantity)} {(selectedItem.unit || '')}</Typography></Box>
                  <Box><Typography variant="caption">{uiText("Sức chứa ô")}</Typography><Typography>{(Number(location.bin.capacity || 0) || uiText('Chưa cấu hình'))}</Typography></Box>
                </Box>
              </Paper>)}
            </Stack>
            : <Alert severity="info">{uiText("Sản phẩm chưa có tồn kho tại vị trí nào.")}</Alert>}
        </Box>
        <Box className="inventory-detail-actions">
          {!canOperate && <Typography variant="caption" color="text.secondary">{uiText("Tài khoản không có quyền inventory.move.")}</Typography>}
          {canOperate && transactionBlockedReason && <Alert severity="warning" sx={{ gridColumn: '1 / -1', flexBasis: '100%' }}>{uiText(transactionBlockedReason)}</Alert>}
          {canOperate && <>
            <Button variant="contained" startIcon={<Remove />} disabled={!selectedTransactionReady || !availableQuantity(selectedItem, cabinetById)} onClick={() => openOperation(selectedItem, 'PICK')}>{uiText("Xuất hàng · PICK")}</Button>
            <Button variant="outlined" startIcon={<Add />} disabled={!selectedTransactionReady || !hasActivePutLocation} onClick={() => openOperation(selectedItem, 'PUT')}>{uiText("Nhập hàng · PUT")}</Button>
          </>}
        </Box>
      </Box>}
    </Drawer>

    <OperationDialog
      canOperate={canOperate}
      open={!!operationItem && !physicalFault}
      busy={busy || operations.isError || physicalFault || liveHealth.isError}
      operation={activeOperation.data}
      hasNext={planIndex + 1 < operationPlan.length}
      onNext={continuePlan}
      onCloseCabinet={() => void finishOperation(false)}
      item={operationItem}
      available={operationItem ? availableQuantity(operationItem, cabinetById) : 0}
      rackAlreadyOpen={activeOperation.data?.phase === 'OPEN_REUSED'}
      canKeepOpen={canKeepOpen}
      kind={operationKind}
      quantity={operationQuantity}
      setQuantity={(value: number) => { setOperationQuantity(value); setOperationPlan([]) }}
      locations={locations.filter(location => {
        const cabinet = cabinetById.get(Number(location.cabinet.id)) || location.cabinet
        return isCabinetActive(cabinet) && !unavailableStatuses.includes(location.status) && !(operationKind === 'PUT' && location.status === 'FULL') && (operationKind === 'PUT' || (stockByItemBin.get(`${operationItem?.id}:${location.bin.id}`) || 0) > 0)
      })}
      location={operationLocation}
      setLocation={(value: string) => { setOperationLocation(value); setOperationPlan([]) }}
      plan={operationPlan}
      planIndex={planIndex}
      phase={operationPhase}
      note={operationNote}
      setNote={setOperationNote}
      error={error}
      onClose={closeOperation}
      onPrepare={buildPlan}
      onStart={() => void submitPlanStep(0)}
      onConfirm={() => void confirmOperation(true)}
      onKeepOpen={() => void finishOperation(true)}
      onFail={() => void confirmOperation(false)}
      locationName={locationName}
      cabinetRackLabel={cabinetRackLabel}
    />
  </Stack>
}

function SummaryMetric({ label, value, icon }: { label: string; value: number | string; icon: React.ReactNode }) {
  useLanguage();
  return <Paper variant="outlined" className="inventory-summary-item"><Box><Typography variant="caption">{uiText(label)}</Typography><Typography className="inventory-summary-value">{value}</Typography></Box><Box className="inventory-summary-icon">{icon}</Box></Paper>
}

function ProductView({ items, onSelect }: { items: any[]; onSelect: (item: any) => void }) {
  useLanguage();
  return <TableContainer component={Paper} variant="outlined" className="inventory-table-wrap">
    <Table size="small" stickyHeader aria-label={uiText("Inventory products")}>
      <TableHead><TableRow>
        <TableCell>{uiText("Sản phẩm")}</TableCell><TableCell align="right">{uiText("Tổng số lượng")}</TableCell><TableCell align="right">{uiText("Có thể xuất")}</TableCell>
        <TableCell>{uiText("Tủ / rack")}</TableCell><TableCell>{uiText("Trạng thái")}</TableCell><TableCell align="right">{uiText("Chi tiết")}</TableCell>
      </TableRow></TableHead>
      <TableBody>
        {items.map(item => {
          const firstLocation = item.locations[0]
          return <TableRow hover={item.transactionReady} key={item.id} aria-disabled={!item.transactionReady}
            data-out-of-stock={!item.total || undefined}
            sx={{ opacity: !item.transactionReady ? 0.45 : item.total ? 1 : 0.6, bgcolor: item.total ? undefined : 'action.hover' }}>
            <TableCell data-label={uiText("Sản phẩm")} className="inventory-product-cell">
              <Typography className="inventory-product-name">{item.item_name}</Typography>
              <Typography variant="caption">{localeText("SKU")}{" "}{item.item_code}{item.barcode || item.item_barcode ? uiText(" · Mã vạch {0}", (item.barcode || item.item_barcode)) : ''}</Typography>
            </TableCell>
            <TableCell data-label={uiText("Tổng số lượng")} align="right"><Typography className="inventory-quantity-value">{displayNumber(item.total)} <small>{(item.unit || '')}</small></Typography></TableCell>
            <TableCell data-label={uiText("Có thể xuất")} align="right"><Typography className="inventory-quantity-value">{item.available} <small>{(item.unit || '')}</small></Typography></TableCell>
            <TableCell data-label={uiText("Tủ / rack")} className="inventory-product-location">
              {firstLocation
                ? <><Typography className="inventory-location-path">{cabinetRackLabel(firstLocation)}</Typography>{item.locations.length > 1 && <Typography variant="caption">{displayNumber(item.locations.length)} {uiText("vị trí")}</Typography>}</>
                : <Typography variant="body2">{uiText("Chưa có vị trí")}</Typography>}
            </TableCell>
            <TableCell data-label={uiText("Trạng thái")}><LocationStatus status={item.stock.label.toUpperCase()} /></TableCell>
            <TableCell data-label={uiText("Chi tiết")} align="right"><Button size="small" aria-label={uiText("Xem {0}", item.item_name)} onClick={() => onSelect(item)} startIcon={<InfoOutlined fontSize="small" />}>{uiText("Chi tiết")}</Button></TableCell>
          </TableRow>
        })}
        {!items.length && <TableRow><TableCell colSpan={6}>
          <Box className="inventory-empty"><Inventory2 color="disabled" /><Typography fontWeight={600}>{uiText("Không có sản phẩm phù hợp")}</Typography><Typography variant="body2">{uiText("Thử tìm kiếm khác hoặc xóa bộ lọc.")}</Typography></Box>
        </TableCell></TableRow>}
      </TableBody>
    </Table>
  </TableContainer>
}

function LocationView({ cabinets, racks, locations, allLocations, stockByItemBin, items, locationName, onSelect }: { cabinets: any[]; racks: any[]; locations: any[]; allLocations: any[]; stockByItemBin: Map<string, number>; items: any[]; locationName: (location: any) => string; onSelect: (location: any) => void }) {
  useLanguage();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [detailRack, setDetailRack] = useState<any | null>(null)
  const renderLocations = (rackLocations: any[], rackId: string) => {
    return rackLocations.map(location => {
                const stockedItems = items.map(item => ({ item, quantity: stockByItemBin.get(`${item.id}:${location.bin.id}`) || 0 })).filter(row => row.quantity > 0)
                const quantity = stockedItems.reduce((sum, row) => sum + row.quantity, 0)
                const capacity = Number(location.bin.capacity || 0)
                const usage = capacity ? Math.min(100, quantity / capacity * 100) : 0
                const ready = isCabinetActive(location.cabinet) && !unavailableStatuses.includes(location.status)
                return <TableRow hover={ready} key={`${rackId}-${location.bin.id}`} aria-disabled={!ready} sx={{ opacity: ready ? 1 : 0.45 }}>
                  <TableCell data-label={uiText("Tủ / rack")} className="inventory-location-table-cell"><Typography className="inventory-location-path">{cabinetRackLabel(location)}</Typography><Typography variant="caption">{location.bin.bin_code}</Typography></TableCell>
                  <TableCell data-label={uiText("Trạng thái")}><LocationStatus status={location.status} /></TableCell>
                  <TableCell data-label={uiText("Hàng lưu trữ")} className="inventory-location-contents">
                    {stockedItems.length ? <Stack spacing={0.25}>{stockedItems.slice(0, 2).map(({ item, quantity: itemQuantity }) => <Typography variant="body2" key={item.id}>{item.item_name} <b>× {itemQuantity}</b></Typography>)}{stockedItems.length > 2 && <Typography variant="caption">+{stockedItems.length - 2} {uiText("more")}</Typography>}</Stack> : <Typography variant="body2">{uiText("Trống")}</Typography>}
                  </TableCell>
                  <TableCell data-label={uiText("Sức chứa")} align="right"><Typography variant="body2" fontWeight={600}>{quantity} / {(capacity || '—')}</Typography><LinearProgress variant="determinate" value={usage} color={usage >= 100 ? 'warning' : 'primary'} sx={{ mt: 0.5, height: 4, borderRadius: 2 }} /></TableCell>
                  <TableCell data-label={uiText("Chi tiết")} align="right"><Tooltip title={stockedItems.length ? uiText('Xem sản phẩm tại vị trí') : uiText('Vị trí chưa có hàng')}><span><IconButton size="small" aria-label={uiText("View {0}", locationName(location))} disabled={!stockedItems.length} onClick={() => { setDetailRack(null); onSelect(location) }}><InfoOutlined fontSize="small" /></IconButton></span></Tooltip></TableCell>
                </TableRow>
    })
  }
  const hasStock = (location: any) => items.some(item => (stockByItemBin.get(`${item.id}:${location.bin.id}`) || 0) > 0)
  return <Stack className="inventory-location-list" spacing={1}>
    {cabinets.map(cabinet => {
      const cabinetId = String(cabinet.id)
      const cabinetLocations = locations.filter(location => String(location.cabinet.id) === cabinetId)
      const cabinetRacks = racks.filter(rack => String(rack.cabinet_id) === cabinetId)
        .sort((a,b) => Number(a.rack_index || a.rack_code || a.id) - Number(b.rack_index || b.rack_code || b.id))
      const stockedRacks = new Set(cabinetLocations.filter(hasStock).map(location => String(location.rack.id)))
      const visibleRacks = expanded[cabinetId] ? cabinetRacks : cabinetRacks.filter(rack => stockedRacks.has(String(rack.id)))
      const fullCabinetLocations = allLocations.filter(location => String(location.cabinet.id) === cabinetId)
      const cabinetQuantity = fullCabinetLocations.reduce((sum, location) => sum + items.reduce((rackSum, item) => rackSum + (stockByItemBin.get(`${item.id}:${location.bin.id}`) || 0), 0), 0)

      return <Paper variant="outlined" className="inventory-cabinet" key={cabinetId} sx={{ opacity: isCabinetActive(cabinet) ? 1 : 0.5 }}>
        <Box className="inventory-cabinet-heading" sx={{ flexWrap: 'wrap' }}>
          <Box><Typography className="inventory-location-path">{cabinetLabel(cabinet)}</Typography><Typography variant="caption">{displayNumber(fullCabinetLocations.length)} {uiText("ô chứa")}</Typography></Box>
          <Stack direction="row" spacing={0.75} alignItems="center"><LocationStatus status={isCabinetActive(cabinet) ? 'ACTIVE' : 'OFFLINE'} /><Chip size="small" label={uiText("{0} units", cabinetQuantity)} variant="outlined" /><Button size="small" aria-expanded={!!expanded[cabinetId]} aria-controls={`cabinet-locations-${cabinetId}`} onClick={() => setExpanded(current => ({ ...current, [cabinetId]: !current[cabinetId] }))} endIcon={<ExpandMore sx={{ transform: expanded[cabinetId] ? 'rotate(180deg)' : undefined }} />}>{uiText(expanded[cabinetId] ? 'Show stocked racks' : 'Show all racks')}</Button></Stack>
        </Box>
        <Box id={`cabinet-locations-${cabinetId}`}>
        <TableContainer>
          <Table size="small" stickyHeader aria-label={uiText("{0} locations", cabinetLabel(cabinet))}>
            <TableHead><TableRow><TableCell>{uiText("Tủ / rack")}</TableCell><TableCell>{uiText("Trạng thái")}</TableCell><TableCell>{uiText("Hàng lưu trữ")}</TableCell><TableCell align="right">{uiText("Sức chứa")}</TableCell><TableCell align="right">{uiText("Chi tiết")}</TableCell></TableRow></TableHead>
            <TableBody>
              {visibleRacks.map(rack => {
                const rackLocations = cabinetLocations.filter(location => String(location.rack.id) === String(rack.id))
                const stockedItems = items.map(item => ({ item, quantity: rackLocations.reduce((sum, location) => sum + (stockByItemBin.get(`${item.id}:${location.bin.id}`) || 0), 0) })).filter(row => row.quantity > 0)
                const quantity = stockedItems.reduce((sum, row) => sum + row.quantity, 0)
                const capacity = rackLocations.reduce((sum, location) => sum + Number(location.bin.capacity || 0), 0)
                const rackStatus = !isCabinetActive(cabinet) ? 'OFFLINE' : rackLocations[0]?.status || String(rack.status || 'READY').toUpperCase()
                return <TableRow key={rack.id} data-testid={rackLocations.length ? 'inventory-location-rack' : 'inventory-empty-rack'}>
                  <TableCell data-label={uiText('T\u1ee7 / rack')}><Typography className="inventory-location-path">{rackLabel(rack)}</Typography></TableCell>
                  <TableCell data-label={uiText('Tr\u1ea1ng th\u00e1i')}><LocationStatus status={rackStatus} /></TableCell>
                  <TableCell data-label={uiText('H\u00e0ng l\u01b0u tr\u1eef')}>{stockedItems.length ? <Typography variant="body2">{stockedItems[0].item.item_name} <b>&times; {displayNumber(stockedItems[0].quantity)}</b>{stockedItems.length > 1 && <Typography component="span" variant="caption" color="text.secondary"> &middot; +{stockedItems.length - 1} {uiText('more')}</Typography>}</Typography> : uiText('Tr\u1ed1ng')}</TableCell>
                  <TableCell data-label={uiText('S\u1ee9c ch\u1ee9a')} align="right">{quantity} / {capacity || '\u2014'}</TableCell>
                  <TableCell data-label={uiText('Chi ti\u1ebft')} align="right"><IconButton size="small" aria-label={uiText('View {0}', `${cabinetLabel(cabinet)} \u00b7 ${rackLabel(rack)}`)} disabled={!rackLocations.length} onClick={() => setDetailRack({ cabinet, rack })}><InfoOutlined fontSize="small" /></IconButton></TableCell>
                </TableRow>
              })}
              {!visibleRacks.length && <TableRow><TableCell colSpan={5}>{uiText('No stocked racks. Expand to view all racks.')}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </TableContainer>
        </Box>
      </Paper>
    })}
    {!cabinets.length && <Box className="inventory-empty"><Inventory2 color="disabled" /><Typography fontWeight={600}>{uiText("Không có vị trí phù hợp")}</Typography><Typography variant="body2">{uiText("Thử đổi tủ, rack hoặc từ khóa.")}</Typography></Box>}
    <Dialog open={!!detailRack} onClose={() => setDetailRack(null)} maxWidth="md" fullWidth>
      <DialogTitle>{detailRack && `${cabinetLabel(detailRack.cabinet)} / ${rackLabel(detailRack.rack)}`}</DialogTitle>
      <DialogContent dividers><TableContainer><Table size="small"><TableHead><TableRow>{['T\u1ee7 / rack', 'Tr\u1ea1ng th\u00e1i', 'H\u00e0ng l\u01b0u tr\u1eef', 'S\u1ee9c ch\u1ee9a', 'Chi ti\u1ebft'].map(label => <TableCell key={label}>{uiText(label)}</TableCell>)}</TableRow></TableHead><TableBody>{detailRack && renderLocations(locations.filter(location => String(location.rack.id) === String(detailRack.rack.id)), String(detailRack.rack.id))}</TableBody></Table></TableContainer></DialogContent>
      <DialogActions><Button onClick={() => setDetailRack(null)}>{uiText('Close')}</Button></DialogActions>
    </Dialog>
  </Stack>
}

function OperationDialog({ busy, operation, hasNext, onNext, onKeepOpen, onCloseCabinet, rackAlreadyOpen, canOperate, open, item, available, kind, quantity, setQuantity, locations, location, setLocation, plan, planIndex, phase, note, setNote, error, onClose, onPrepare, onStart, onConfirm, onFail, locationName, cabinetRackLabel }: any) {
  useLanguage();
  const step = plan[planIndex]
  const selectedLocation = locations.find((candidate: any) => location !== 'auto' && String(candidate.bin.id) === String(location))
  const selectedCurrent = selectedLocation?.quantityFor ? selectedLocation.quantityFor(item?.id) : 0
  const selectedCapacity = Number(selectedLocation?.bin?.capacity || 0)
  const target = step?.location || selectedLocation

  return <Dialog className="inventory-operation-dialog" open={open} onClose={onClose} fullWidth maxWidth="sm">
    <DialogTitle className="inventory-dialog-title"><LanguageSelector />
      <Box><Typography variant="overline">{kind === 'PICK' ? uiText('Xuất hàng · PICK') : uiText('Nhập hàng · PUT')}</Typography><Typography component="h2">{item?.item_name}</Typography></Box>
      <IconButton aria-label={uiText("Đóng thao tác")} onClick={onClose} disabled={busy || ['sending', 'awaiting', 'closing', 'decision'].includes(phase)}><Close /></IconButton>
    </DialogTitle>
    <DialogContent dividers>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{errorText(error)}</Alert>}
      {phase === 'preview' && <Stack className="inventory-operation-form" spacing={1.25}>
        <Box className="inventory-operation-product"><Typography variant="caption">{uiText("Sản phẩm / SKU")}</Typography><Typography fontWeight={600}>{item?.item_name} · {item?.item_code}</Typography></Box>
        <Box className="inventory-operation-available"><Typography variant="caption">{uiText("Có thể xuất")}</Typography><Typography className="inventory-operation-available-value">{available} <small>{(item?.unit || '')}</small></Typography></Box>
        <Box>
          <Typography className="inventory-field-label">{uiText("Số lượng")}</Typography>
          <Box className="inventory-quantity-stepper">
            <IconButton aria-label={uiText("Giảm số lượng")} onClick={() => setQuantity(Math.max(1, quantity - 1))} disabled={quantity <= 1}><Remove /></IconButton>
            <TextField size="small" type="number" value={quantity} onChange={event => setQuantity(Number(event.target.value))} inputProps={{ min: 1, step: 1, 'aria-label': uiText('Số lượng thao tác') }} />
            <IconButton aria-label={uiText("Tổng số lượng")} onClick={() => setQuantity(quantity + 1)}><Add /></IconButton>
          </Box>
        </Box>
        <FormControl size="small" fullWidth>
          <InputLabel id="inventory-operation-location-label">{uiText("Vị trí thao tác")}</InputLabel>
          <Select labelId="inventory-operation-location-label" value={location} label={uiText("Vị trí thao tác")} disabled={!canOperate} onChange={event => setLocation(event.target.value)}>
            <MenuItem value="auto">{uiText("Tự động đề xuất")}</MenuItem>
            {locations.map((candidate: any) => <MenuItem key={candidate.bin.id} value={String(candidate.bin.id)}>{locationName(candidate)} · {statusText(candidate.status)}</MenuItem>)}
          </Select>
        </FormControl>
        {selectedLocation && <Typography className="inventory-selected-capacity">{uiText("Hiện có")} {selectedCurrent} {uiText("· Sức chứa ô")} {(selectedCapacity || uiText('Chưa cấu hình'))} {uiText("· Sau")} {uiText(kind)}: {selectedCurrent + (kind === 'PUT' ? quantity : -quantity)}</Typography>}
        {target && <Box className="inventory-operation-target"><Typography variant="caption">{plan.length ? uiText('Vị trí đề xuất') : uiText('Vị trí đã chọn')}</Typography><Typography className="inventory-location-path">{cabinetRackLabel(target)}</Typography></Box>}
        {plan.length > 0 && <Box className="inventory-operation-plan">
          <Typography className="inventory-field-label">{uiText("Kế hoạch thao tác")}</Typography>
          {plan.map((entry: any) => <Box className="inventory-operation-plan-row" key={entry.location.bin.id}>
            <Box><Typography className="inventory-location-path">{cabinetRackLabel(entry.location)}</Typography><Typography variant="caption">{entry.location.bin.bin_code}</Typography></Box>
            <Typography fontWeight={700}>{displayNumber(entry.quantity)} {uiText("· còn lại")} {entry.after}</Typography>
          </Box>)}
        </Box>}
        {!plan.length && <Button variant="outlined" onClick={onPrepare} disabled={quantity < 1}>{uiText("Xem vị trí đề xuất")}</Button>}
      </Stack>}
      {phase === 'sending' && <Stack spacing={1.25} alignItems="center" sx={{ py: 2 }}><CircularProgress size={28} /><Typography>{uiText("Đang gửi tới tủ workflow…")}</Typography>{step && <Typography color="text.secondary">{locationName(step.location)} · {displayNumber(step.quantity)}</Typography>}</Stack>}
      {phase === 'awaiting' && <Stack spacing={1.25}>
        {rackAlreadyOpen && <Alert severity="success">{uiText('Rack đang mở đã sẵn sàng. Không gửi lại OPEN.')}</Alert>}
        <Typography fontWeight={700}>{uiText(kind === 'PICK' ? 'Bạn đã lấy hàng khỏi rack này chưa?' : 'Bạn đã đặt hàng vào rack này chưa?')}</Typography>
        <Alert severity="info">{uiText("Tủ đã sẵn sàng. Chỉ xác nhận sau khi đã thực sự lấy hoặc đặt hàng.")}</Alert>
        <Box className="inventory-operation-target inventory-operation-confirm-target"><Typography variant="caption">{uiText("Confirm target")}</Typography><Typography className="inventory-location-path">{step && cabinetRackLabel(step.location)}</Typography><Typography>{uiText("Quantity:")} <b>{displayNumber(step?.quantity)}</b></Typography></Box>
        <TextField label={uiText("Ghi chú xác nhận")} value={note} onChange={event => setNote(event.target.value)} required multiline minRows={2} />
      </Stack>}
      {phase === 'decision' && <Stack spacing={1.5}>
        <Alert severity="success">{uiText(kind === 'PICK' ? 'Xuất hàng thành công' : 'Nhập hàng thành công')}</Alert>
        <Typography>{item?.item_name} · {displayNumber(step?.quantity)} · {step && cabinetRackLabel(step.location)}</Typography>
        <Typography variant="caption">{operation?.id}</Typography>
        <Typography>{uiText("Tồn kho đã cập nhật. Chọn giữ tủ mở hoặc đóng tủ.")}</Typography>
      </Stack>}
      {phase === 'closing' && <Stack spacing={1.5}><LinearProgress /><Typography>{uiText("Đang đóng tủ. Chờ Simulation xác nhận CLOSED.")}</Typography></Stack>}
      {phase === 'done' && operation?.phase === 'CLOSE_FAILED' && <Alert severity="warning">{getLanguage() === 'en'
        ? 'The goods result is recorded and will be sent to the Server. The cabinet did not close; inspect it before continuing.'
        : 'Kết quả hàng hóa đã được ghi nhận và sẽ gửi về Server. Đóng tủ không thành công; kiểm tra tủ trước khi tiếp tục.'}</Alert>}
      {phase === 'done' && operation?.phase !== 'CLOSE_FAILED' && <Alert severity="success">{uiText(operation?.phase === 'KEEP_OPEN' ? "Giao dịch hoàn tất. tủ vẫn OPEN / ACTIVE." : "Giao dịch hoàn tất. tủ đã đóng.")}</Alert>}
      {phase === 'failed' && <Alert severity="warning">{uiText("Thao tác đang dừng. Trạng thái xác nhận hàng và tồn kho được giữ nguyên.")}</Alert>}
    </DialogContent>
    <DialogActions>
      {phase === 'preview' && <><Button onClick={onClose}>{uiText("Hủy")}</Button><Button onClick={onPrepare} disabled={quantity < 1}>{uiText("Xem kế hoạch")}</Button><Button variant="contained" onClick={onStart} disabled={busy || !plan.length}>{uiText("Bắt đầu")} {uiText(kind)}</Button></>}
      {phase === 'awaiting' && <><Button color="error" onClick={onFail} disabled={busy || !note.trim()}>{uiText("Thất bại / Hủy")}</Button><Button variant="contained" onClick={onConfirm} disabled={busy || !note.trim()}>{uiText("Xác nhận đã lấy / đặt hàng")}</Button></>}
      {phase === 'decision' && <><Button disabled={busy} variant="outlined" onClick={onKeepOpen}>{uiText('Keep Cabinet Open')}</Button><Button disabled={busy} variant="contained" onClick={onCloseCabinet}>{uiText('Close Cabinet')}</Button></>}
      {phase === 'done' && hasNext && <Button disabled={busy} variant="contained" onClick={onNext}>{uiText('Giao dịch tiếp theo')}</Button>}
      {['done', 'failed'].includes(phase) && <Button onClick={onClose}>{uiText("Đóng")}</Button>}
    </DialogActions>
  </Dialog>
}
