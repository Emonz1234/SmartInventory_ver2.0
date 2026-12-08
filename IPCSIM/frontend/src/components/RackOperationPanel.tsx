import { t as localeText } from "../i18n";
import { formatNumber as displayNumber } from "../i18n";
import { formatNumber } from "../i18n";
import { systemText } from '../i18n';
import { formatTimeShort } from '../utils/date';
import { t as localeTemplate } from "../i18n";
import { t as sharedText, getLanguage, errorText, useLanguage, LanguageSelector } from '../i18n';
import type { ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Paper, Stack, Tooltip, Typography } from '@mui/material'
import { CheckCircle, Home, StopCircle } from '@mui/icons-material'
import { SimulationResumeDialog } from './SimulationResumeDialog'
import { SimulationFaultDialog } from './SimulationFaultDialog'
import { MaintenanceNotice } from './MaintenanceNotice'
import { recoveryIsReady, recoveryWasAcknowledged } from './simulationRecovery'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@api/client'
import { systemAPI } from '@api/system'

// Additional UI copy for mechanical state, recovery and rack locations.
const uiText = sharedText



type Rack = { rack_index?: number; id: number; rack_code: string; rack_name?: string; cabinet_index?: number }
type Step = { rack: Rack; direction: 'LEFT' | 'RIGHT'; fromGap: number; toGap: number }
type CommandRequest = { kind: Command['kind']; rack: Rack; targetGap: number; sourceGap: number | null; steps: Step[]; sequenceRacks: Rack[] }
type VentilationView = { phase: string; baselineId: number; sentRackIds: number[]; completedRackIds: number[] }
type Command = {
  id: string
  kind: 'OPEN' | 'HOME'
  rack: Rack
  targetGap: number
  sourceGap: number | null
  steps: Step[]
  sequenceRacks: Rack[]
  phase: 'QUEUED' | 'SENDING' | 'WAITING' | 'ERROR'
  baselineId?: number
  startedAt?: number
  error?: any
}
type LogEntry = { id: string; time: number; message: string; tone?: 'error' | 'success'; failure?: any }

const STEP_ESTIMATE_MS = 4500
const TELEMETRY_TIMEOUT_MS = 90000

function rackOrder(rack: Rack) {
  const address = Number(rack.rack_index ?? rack.rack_code)
  return Number.isFinite(address) ? address : Number(rack.id)
}

function hardwareAddress(rack: Rack) {
  return Number(rack.rack_code)
}

function gapForRack(order: number, rackCount = 6) {
  return rackCount === 3 ? Math.max(1, order - 1) : order <= 2 ? 1 : order - 1
}

function rackPositionUnits(index: number, gap: number) {
  return index * 2 + (index >= gap ? 1 : 0)
}

function makeSteps(racks: Rack[], fromGap: number | null, toGap: number): Step[] {
  if (fromGap === null || fromGap === toGap) return []
  if (toGap > fromGap) {
    return Array.from({ length: toGap - fromGap }, (_, index) => {
      const order = fromGap + index + 1
      return { rack: racks[order - 1], direction: 'LEFT' as const, fromGap: order - 1, toGap: order }
    }).filter(step => !!step.rack)
  }
  return Array.from({ length: fromGap - toGap }, (_, index) => {
    const order = fromGap - index
    return { rack: racks[order - 1], direction: 'RIGHT' as const, fromGap: order, toGap: order - 1 }
  }).filter(step => !!step.rack)
}

function formatGap(gap: number | null, rackCount = 6, homeGap = rackCount) {
  if (!gap) return uiText('Chưa xác định')
  return gap === homeGap ? (getLanguage() === 'vi' ? `HOME · bên phải R${homeGap}` : `HOME · right of R${homeGap}`) : `R${gap} ↔ R${gap + 1}`
}

interface RackOperationPanelProps {
  utilities?: (disabled: boolean) => ReactNode
  cabinetActive?: boolean
  cabinetId: string | undefined
  racks: Rack[]
  session: string
  permissions: string[]
  onSessionExpired: () => void
  onLightRequest: (rack: Rack, action: 'LIGHT' | 'LIGHT_OFF') => void
  lightBusy?: boolean
  ventilation?: VentilationView | null
  externalVentilated?: boolean
  onBusyChange?: (busy: boolean) => void
  onSimulationRestart?: () => void
  onFaultVisibilityChange?: (visible: boolean) => void
  onRecoveryStarted?: (action: 'RESUME' | 'HOME', baselineId: number) => void
  externalError?: any
  onVentilatedChange?: (ventilated: boolean) => void
  externalGapInvalidation?: string
  blocked?: boolean
}

export const RackOperationPanel = ({ utilities, cabinetActive = true, cabinetId, racks: sourceRacks, session, permissions, onSessionExpired, ventilation = null, externalVentilated = false, onBusyChange, onSimulationRestart, onFaultVisibilityChange, onRecoveryStarted, externalError, onVentilatedChange, externalGapInvalidation = '', blocked = false }: RackOperationPanelProps) => {
  useLanguage();
  const queryClient = useQueryClient()
  const sortedRacks = useMemo(() => [...sourceRacks].sort((a, b) => rackOrder(a) - rackOrder(b)), [sourceRacks])
  const [currentGap, setCurrentGap] = useState<number | null>(null)
  const [activeRackId, setActiveRackId] = useState<number | null>(null)
  const [groupVentilated, setGroupVentilated] = useState(false)
  const [queue, setQueue] = useState<Command[]>([])
  const [current, setCurrent] = useState<Command | null>(null)
  const [confirmation, setConfirmation] = useState<CommandRequest | null>(null)
  const [resuming, setResuming] = useState<any>(null)
  const [executionDialogOpen, setExecutionDialogOpen] = useState(false)
  const [lastCompleted, setLastCompleted] = useState<Command | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const logEnd = useRef<HTMLDivElement | null>(null)
  const dispatched = useRef(new Set<string>())
  const stopRequested = useRef(new Set<string>())
  const cabinetActiveRef = useRef(cabinetActive)
  cabinetActiveRef.current = cabinetActive
  const initialStateResolved = useRef(currentGap !== null)
  const invalidatedOperation = useRef('')
  const gapRef = useRef<number | null>(currentGap)
  const activeRackRef = useRef<number | null>(null)

  const health = useQuery({ queryKey: ['cabinet-operation-health'], queryFn: async () => (await systemAPI.getSystemHealth()).data, refetchInterval: 2000 })
  const telemetry = useQuery({
    queryKey: ['cabinet-operation-live-telemetry', cabinetId],
    queryFn: async () => (await systemAPI.getOperationData(100)).data.data,
    refetchInterval: (current && ['SENDING', 'WAITING'].includes(current.phase)) || (ventilation && ['sending', 'waiting'].includes(ventilation.phase)) ? 500 : 1500,
    staleTime: 0
  })
  const device = health.data as any
  const isSimulation = device?.device_type === 'IPCSIM' || device?.simulation_online === true
  const racks = useMemo(() => sortedRacks.slice(0, 6), [sortedRacks])
  const rackCount = 6
  const homeGap = isSimulation ? 6 : 3
  const topologyValid = sortedRacks.length === rackCount
  const physicalHistory = useQuery({
    queryKey: ['physical-rack-command-history', cabinetId],
    enabled: device?.device_type === 'IPC',
    queryFn: async () => (await api.get('/device/snapshot')).data.operation_history || [],
    refetchInterval: current ? 500 : 2000
  })
  const connected = !!device?.serial_connected
<<<<<<< Updated upstream
  const canOperate = permissions.includes('cabinet.control')
=======
  const isHardwareRackUnsupported = (rack: Rack) => device?.device_type === 'IPC' &&
    (hardwareAddress(rack) > 3 || device?.hardware_racks?.[hardwareAddress(rack)]?.hardware_error === 'INVALID_RACK')
  const hardwareRackState = (rack: Rack) => {
    const cached = device?.hardware_racks?.[hardwareAddress(rack)]
    return ['OPENED', 'CLOSED'].includes(cached?.hardware_state) ? cached.hardware_state : cached?.last_confirmed_state
  }
  const availableHardwareRacks = racks.filter(rack => !isHardwareRackUnsupported(rack))
  const canOperate = permissions.includes('inventory.add_operation')
>>>>>>> Stashed changes
  const canRecover = cabinetActive && permissions.includes('cabinet.control')
  const simulationAvailable = !isSimulation || device?.simulation_online === true
  const mechanical = (device?.simulation_states || []).find((entry: any) => entry.cabinet_index === (racks[0]?.cabinet_index ?? Math.floor((Number(racks[0]?.rack_code) - 1) / 6) + 1))
  const fault = mechanical?.fault_context
  const recoveryHistory = useQuery({
    queryKey: ['simulation-recovery-history', cabinetId, session],
    enabled: isSimulation && !!session,
    queryFn: async () => (await api.get('/operator/simulation-state', { headers: { 'X-Operator-Session': session } })).data.history || [],
    refetchInterval: 5000
  })
  const mechanicalLocked = isSimulation && (!mechanical?.online || ['ERROR', 'RECOVERING', 'STOPPED', 'COMMUNICATION_LOST'].includes(mechanical?.system_state))
  const [incident, setIncident] = useState<any>(null)
  const [pendingRecovery, setPendingRecovery] = useState<any>(null)
  const recoveryInFlight = useRef(false)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryError, setRecoveryError] = useState<any>('')
  const bootSeen = useRef<string | null>(null)
  const [checkBusy, setCheckBusy] = useState(false)
  const checkFaults = async () => {
    if (!cabinetActiveRef.current || !canRecover) return
    setCheckBusy(true)
    setRecoveryError('')
    try {
      const group = mechanical?.cabinet_index ?? racks[0]?.cabinet_index ?? Math.floor((Number(racks[0]?.rack_code) - 1) / 6) + 1
      await api.post('/operator/simulation-check', { cabinet_index: group }, { headers: { 'X-Operator-Session': session } })
      await health.refetch()
    } catch (error: any) {
      if (error?.response?.status === 403) onSessionExpired()
      setRecoveryError(error)
    } finally { setCheckBusy(false) }
  }
  const recoveryOnline = !!mechanical?.online && connected && simulationAvailable && !health.isError
  const recoveryReady = recoveryIsReady(mechanical, recoveryOnline, incident)
  const faultVisible = !!incident
  const controlLocked = mechanicalLocked || faultVisible || recoveryBusy
  const controlLockedRef = useRef(controlLocked)
  controlLockedRef.current = controlLocked
  useEffect(() => {
    if (incident?.context?.error_code === 'COMMUNICATION_LOST' && recoveryOnline && !fault && !mechanicalLocked) setIncident(null)
  }, [incident, recoveryOnline, fault, mechanicalLocked])
  const performRecovery = async (action: 'RESUME' | 'HOME') => {
    if (!cabinetActiveRef.current || !mechanical || !recoveryReady || !canRecover || recoveryInFlight.current ||
      !(mechanical.allowed_actions || []).includes(action)) return
    recoveryInFlight.current = true
    setRecoveryBusy(true)
    setRecoveryError('')
    const request = { action, faultId: fault.fault_id, commandId: fault.command_id,
      bootId: mechanical.boot_id, sequence: mechanical.sequence, requestId: null }
    setPendingRecovery(request)
    try {
      const response = await api.post('/operator/simulation-recovery', { cabinet_index: mechanical.cabinet_index, action, fault_id: fault.fault_id, confirmed: true }, { headers: { 'X-Operator-Session': session } })
      setPendingRecovery((previous: any) => previous ? { ...previous, requestId: response.data.request_id } : null)
      await health.refetch()
    } catch (error: any) {
      if (error?.response?.status === 403) onSessionExpired()
      setRecoveryError(error)
      setPendingRecovery(null)
      recoveryInFlight.current = false
      setRecoveryBusy(false)
    }
  }
  const ready = (isSimulation || device?.hardware_commands_supported === true) && cabinetActive && !!cabinetId && topologyValid && connected && simulationAvailable && canOperate && !blocked && !health.isError && !telemetry.isError && !current?.error && !controlLocked

  const addLog = (message: string, tone?: LogEntry['tone'], failure?: any) => {
    const now = new Date()
    setLogs(previous => [...previous, { id: `${now.getTime()}-${Math.random()}`, time: now.getTime(), message, tone, failure }].slice(-50))
  }

  useEffect(() => {
    gapRef.current = currentGap
  }, [currentGap])
  useEffect(() => {
    activeRackRef.current = activeRackId
  }, [activeRackId])
  useEffect(() => {
    logEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [logs])
  useEffect(() => {
    if (current || !queue.length || controlLocked) return
    setCurrent(queue[0])
    setQueue(previous => previous.slice(1))
  }, [current, queue, controlLocked])
  useEffect(() => {
    onBusyChange?.(!!current || queue.length > 0 || !!confirmation || controlLocked || !!mechanical?.active_command_id)
  }, [confirmation, current, onBusyChange, queue.length, controlLocked, mechanical?.active_command_id])
  useEffect(() => { onFaultVisibilityChange?.(faultVisible) }, [faultVisible, onFaultVisibilityChange])
  useEffect(() => {
    const errorPresent = isSimulation && (mechanical?.system_state === 'ERROR' || mechanical?.system_state === 'STOPPED' ||
      mechanical?.system_state === 'COMMUNICATION_LOST' || !!fault && mechanicalLocked ||
      current?.phase === 'ERROR' || !!externalError)
    if (!errorPresent) return
    setIncident((previous: any) => ({
      cabinetIndex: mechanical?.cabinet_index ?? racks[0]?.cabinet_index,
      bootId: mechanical?.boot_id ?? previous?.bootId,
      context: fault ? { ...fault } : previous?.context,
      command: mechanical?.current_command ?? previous?.command ?? (current ? { action: current.kind, rack_id: Number(current.rack.rack_code), target_gap: current.targetGap } : null),
      localCommand: previous?.localCommand ?? current,
      error: current?.error || externalError || previous?.error,
      gap: mechanical?.current_gap ?? previous?.gap
    }))
    setConfirmation(null)
    setExecutionDialogOpen(false)
    setQueue(previous => previous.length ? [] : previous)
  }, [isSimulation, mechanical, fault, mechanicalLocked, current?.phase, current?.error, externalError])

  useEffect(() => {
    if (!pendingRecovery || !recoveryOnline || mechanical?.boot_id !== pendingRecovery.bootId ||
      !(mechanical.sequence > pendingRecovery.sequence)) return
    const rejected = mechanical.event === 'CONTROL_REJECTED' && mechanical.request_id === pendingRecovery.requestId
    const newFault = mechanical.system_state === 'ERROR' && !fault?.cleared
    const acknowledged = recoveryWasAcknowledged(mechanical, pendingRecovery)
    if (!acknowledged && !rejected && !newFault) return
    recoveryInFlight.current = false
    setRecoveryBusy(false)
    setPendingRecovery(null)
    if (rejected || newFault) {
      setRecoveryError(rejected ? 'Recovery was rejected. Check the current Simulation state.' : 'The fault is active again. Wait for Simulation to clear it.')
      return
    }
    const baselineId = Math.max(0, ...(telemetry.data || []).map((entry: any) => Number(entry.id) || 0))
    setQueue([])
    if (pendingRecovery.action === 'RESUME') {
      if (!current && !blocked) setResuming({ ...pendingRecovery, cabinetIndex: mechanical.cabinet_index, operation: incident?.context?.operation || incident?.command?.action })
      setCurrent(previous => previous ? { ...previous, phase: 'WAITING', error: undefined, baselineId, startedAt: Date.now() } : null)
    } else {
      setCurrent(null)
      setLastCompleted(null)
    }
    setIncident(null)
    setExecutionDialogOpen(pendingRecovery.action === 'RESUME' && !!current)
    onRecoveryStarted?.(pendingRecovery.action, baselineId)
  }, [pendingRecovery, recoveryOnline, mechanical, mechanicalLocked, fault, telemetry.data, onRecoveryStarted])

  useEffect(() => {
    onVentilatedChange?.(groupVentilated)
  }, [groupVentilated, onVentilatedChange])

  useEffect(() => {
    if (mechanicalLocked && fault) {
      setQueue(previous => previous.length ? [] : previous)
      setCurrent(previous => previous && previous.phase !== 'ERROR' ? { ...previous, phase: 'ERROR', error: fault.error_code } : previous)
    } else if (fault?.resumed) {
      setCurrent(previous => previous?.phase === 'ERROR' && previous.id === mechanical?.active_command_id ? { ...previous, phase: 'WAITING', error: undefined, startedAt: Date.now() } : previous)
    }
  }, [mechanicalLocked, fault?.fault_id, fault?.resumed, mechanical?.active_command_id, mechanical?.online, mechanical?.system_state])

  useEffect(() => {
    if (device?.device_type === 'IPC') {
      const openRack = racks.find(rack => hardwareRackState(rack) === 'OPENED')
      const supportedRacks = racks.filter(rack => !isHardwareRackUnsupported(rack))
      const allClosed = supportedRacks.length > 0 && supportedRacks.every(rack => hardwareRackState(rack) === 'CLOSED')
      if (openRack || allClosed) {
        const opened = !!openRack
        gapRef.current = opened ? gapForRack(racks.findIndex(r => r.id === openRack.id) + 1, rackCount) : homeGap
        activeRackRef.current = opened ? openRack.id : null
        setCurrentGap(gapRef.current)
        setActiveRackId(activeRackRef.current)
        initialStateResolved.current = true
      }
      return
    }
    if (mechanical) {
      if (mechanical.online && mechanical.boot_id) {
        if (bootSeen.current && bootSeen.current !== mechanical.boot_id) {
          setQueue([])
          setCurrent(null)
          setConfirmation(null)
          setExecutionDialogOpen(false)
          setLastCompleted(null)
          setPendingRecovery(null)
          recoveryInFlight.current = false
          setRecoveryBusy(false)
          setRecoveryError('')
          onSimulationRestart?.()
        }
        bootSeen.current = mechanical.boot_id
      }
      setGroupVentilated(mechanical.system_state === 'VENTILATED')
      setCurrentGap(mechanical.current_gap)
      gapRef.current = mechanical.current_gap
      const active = racks.find(rack => Number(rack.rack_code) === mechanical.active_rack)
      setActiveRackId(active?.id ?? null)
      activeRackRef.current = active?.id ?? null
      initialStateResolved.current = true
      return
    }
    if (!device || !telemetry.data || !racks.length) return
    const latest = new Map<number, any>()
    for (const entry of telemetry.data) {
      if (!racks.some(rack => Number(rack.id) === Number(entry.rack_id))) continue
      const previous = latest.get(Number(entry.rack_id))
      if (!previous || Number(entry.id) > Number(previous.id)) latest.set(Number(entry.rack_id), entry)
    }
    const openEntry = [...latest.values()]
      .filter(entry => Number(entry.is_endpoint) === 1 && Number(entry.state) === -1 && Number(entry.displacement) > 0)
      .sort((a, b) => Number(b.id) - Number(a.id))[0]
    if (openEntry) {
      const openRack = racks.find(rack => Number(rack.id) === Number(openEntry.rack_id))
      if (openRack) {
        const order = racks.findIndex(rack => rack.id === openRack.id) + 1
      const inferredGap = gapForRack(order, rackCount)
        if (gapRef.current !== inferredGap) {
          gapRef.current = inferredGap
          setCurrentGap(inferredGap)
        }
        if (activeRackRef.current !== openRack.id) {
          activeRackRef.current = openRack.id
          setActiveRackId(openRack.id)
        }
      }
    } else if (!initialStateResolved.current) {
      initialStateResolved.current = true
      const moving = [...latest.values()].some((entry: any) => Number(entry.movement_speed) > 0 && Number(entry.is_endpoint) !== 1)
      if (!moving && gapRef.current === null && isSimulation) {
        gapRef.current = homeGap
        setCurrentGap(homeGap)
      }
    }
  }, [device, isSimulation, racks, telemetry.data, mechanical, rackCount, homeGap])

  useEffect(() => {
    if (mechanical || !externalGapInvalidation || invalidatedOperation.current === externalGapInvalidation) return
    invalidatedOperation.current = externalGapInvalidation
    initialStateResolved.current = true
    gapRef.current = null
    activeRackRef.current = null
    setCurrentGap(null)
    setActiveRackId(null)
    addLog('GAP state unavailable after ventilation · Return Home to re-establish', 'error')
  }, [externalGapInvalidation])

  useEffect(() => {
    if (!mechanical && externalVentilated) setGroupVentilated(true)
  }, [externalVentilated])

  useEffect(() => {
    if (!cabinetActive || controlLocked || !current || current.phase !== 'QUEUED' || dispatched.current.has(current.id)) return
    dispatched.current.add(current.id)
    const send = async () => {
      try {
        const before = await systemAPI.getOperationData(100)
        if (!cabinetActiveRef.current || controlLockedRef.current) {
          dispatched.current.delete(current.id)
          return
        }
        const baselineId = Math.max(0, ...(before.data.data || []).map((entry: any) => Number(entry.id) || 0))
        setCurrent(previous => previous?.id === current.id ? { ...previous, phase: 'SENDING', baselineId, startedAt: Date.now() } : previous)
        addLog(current.kind === 'HOME' ? 'RETURN_HOME requested' : `OPEN_RACK ${racks.findIndex(rack => rack.id === current.rack.id) + 1} requested`)
        const requestKey = current.id
        const response = await api.post('/operator/device-commands', {
          rack_id: Number(current.rack.id), kind: !isSimulation && current.kind === 'HOME' ? 'CLOSE' : current.kind, request_key: requestKey
        }, { headers: { 'X-Operator-Session': session } })
        if (response.data.state !== 'local_sent') throw new Error('Serial delivery is uncertain; inspect the cabinet before retrying.')
        setCurrent(previous => previous?.id === current.id ? { ...previous, phase: 'WAITING' } : previous)
        addLog(`${current.kind === 'HOME' ? 'HOME' : localeTemplate("Rack {0}", racks.findIndex(rack => rack.id === current.rack.id) + 1)} command sent · waiting for endpoint`)
      } catch (error: any) {
        if (error?.response?.status === 403) onSessionExpired()
        const message = error?.response?.data?.detail || error?.message || 'Command could not be confirmed.'
        setCurrent(previous => previous?.id === current.id ? { ...previous, phase: 'ERROR', error: error || message } : previous)
        addLog(`ERROR · ${message}`, 'error', error)
      }
    }
    void send()
  }, [cabinetActive, controlLocked, current?.id, current?.phase, onSessionExpired, racks, session, isSimulation])

  useEffect(() => {
    if (device?.device_type !== 'IPC' || !current || !['SENDING', 'WAITING'].includes(current.phase)) return
    const result = physicalHistory.data?.find((row: any) => row.id === current.id)
    if (result?.execution_state === 'completed') {
      setLastCompleted(current)
      setCurrent(null)
      addLog(current.kind === 'HOME' ? 'Return Home complete' : 'Rack opened', 'success')
      void health.refetch()
      void queryClient.invalidateQueries({ queryKey: ['cabinet', cabinetId, 'racks'] })
    } else if (['fault', 'failed', 'rejected', 'communication_lost'].includes(result?.execution_state)) {
      const message = result.execution_error || 'Hardware command failed; inspect the cabinet.'
      setCurrent(previous => previous?.id === current.id ? { ...previous, phase: 'ERROR', error: message } : previous)
      addLog(message, 'error')
    }
  }, [device?.device_type, physicalHistory.data, current, cabinetId, queryClient])

  useEffect(() => {
    if (device?.device_type === 'IPC' || mechanicalLocked || !current || !['SENDING', 'WAITING'].includes(current.phase) || current.baselineId === undefined || !telemetry.data) return
    const baselineId = current.baselineId
    // Simulation snapshots identify the logical endpoint, including after a
    // resume. Old ERROR frames must not invalidate a resumed command.
    if (isSimulation && mechanical) {
      if (!mechanical.online || mechanical.active_command_id || mechanical.last_command_id !== current.id || fault ||
        !(current.kind === 'HOME' ? mechanical.system_state === 'IDLE' && mechanical.current_gap === 6 :
          mechanical.system_state === 'OPEN' && mechanical.active_rack === Number(current.rack.rack_code))) return
      setLastCompleted(current)
      setCurrent(null)
      addLog(current.kind === 'HOME' ? 'Return Home complete' : 'Rack opened', 'success')
      void queryClient.invalidateQueries({ queryKey: ['cabinet', cabinetId, 'racks'] })
      return
    }
    const recentCommandEvents = telemetry.data
      .filter((entry: any) => Number(entry.id) > baselineId && Number(entry.rack_id) === Number(current.rack.id))
      .sort((a: any, b: any) => Number(b.id) - Number(a.id))
    const failedEntry = recentCommandEvents.find((entry: any) => Number(entry.is_endpoint) === 1 && Number(entry.state) === -2)
    if (failedEntry) {
      const message = `Simulation reported ERROR for Rack ${racks.findIndex(rack => rack.id === current.rack.id) + 1}. Inspect the cabinet before retrying.`
      setCurrent(previous => previous?.id === current.id ? { ...previous, phase: 'ERROR', error: message } : previous)
      addLog(`ERROR · ${message}`, 'error')
      return
    }
    const finalEntry = telemetry.data
      .filter((entry: any) => Number(entry.id) > baselineId && Number(entry.rack_id) === Number(current.rack.id))
      .sort((a: any, b: any) => Number(b.id) - Number(a.id))
      .find((entry: any) => Number(entry.is_endpoint) === 1 && Number(entry.state) === -1 &&
        (current.kind === 'HOME' ? Number(entry.displacement) <= 0 : Number(entry.displacement) >= 64))
    if (!finalEntry) return
    const nextGap = current.targetGap
    gapRef.current = nextGap
    activeRackRef.current = current.kind === 'HOME' ? null : current.rack.id
    setCurrentGap(nextGap)
    setActiveRackId(activeRackRef.current)
    addLog(current.kind === 'HOME' ? 'Return Home complete · GAP is right of Rack 6' : localeTemplate("Rack {0} opened · GAP aligned", racks.findIndex(rack => rack.id === current.rack.id) + 1), 'success')
    setLastCompleted(current)
    setCurrent(null)
    void queryClient.invalidateQueries({ queryKey: ['cabinet', cabinetId, 'racks'] })
  }, [cabinetId, current, queryClient, racks, telemetry.data, mechanicalLocked, isSimulation, mechanical, fault])

  useEffect(() => {
    // A local delivery/telemetry failure can precede the mechanical fault
    // snapshot. Suspend only this workflow's confirmed active command through
    // the existing STOP API, so Simulation retains the physical checkpoint.
    if (!isSimulation || current?.phase !== 'ERROR' || fault || !mechanical?.online ||
      mechanical.active_command_id !== current.id || stopRequested.current.has(current.id)) return
    stopRequested.current.add(current.id)
    void api.post('/operator/simulation-stop', { address: Number(current.rack.rack_code) },
      { headers: { 'X-Operator-Session': session } }).then(() => health.refetch()).catch((error: any) => {
        if (error?.response?.status === 403) onSessionExpired()
        setRecoveryError(error)
      })
  }, [isSimulation, current?.id, current?.phase, fault, mechanical, session])

  useEffect(() => {
    if (!current || current.phase !== 'WAITING' || !current.startedAt) return
    const timer = window.setTimeout(() => {
      if (isSimulation) {
        stopRequested.current.add(current.id)
        void api.post('/operator/simulation-stop', { address: Number(current.rack.rack_code) }, { headers: { 'X-Operator-Session': session } }).catch(() => health.refetch())
      }
      const message = 'No endpoint confirmation received within 90 seconds. Check the rack before any retry.'
      setCurrent(previous => previous?.id === current.id ? { ...previous, phase: 'ERROR', error: message } : previous)
      addLog(`ERROR · ${message}`, 'error')
    }, Math.max(0, TELEMETRY_TIMEOUT_MS - (Date.now() - current.startedAt)))
    return () => window.clearTimeout(timer)
  }, [current?.id, current?.phase, current?.startedAt, isSimulation, session])

  const resetLocalOperation = async () => {
    if (isSimulation || !canOperate) return
    const rack = current?.rack || racks.find(r => Number(r.rack_code) === 1)
    if (!rack) return
    try {
      await api.post('/operator/device-commands', {
        rack_id: Number(rack.id), kind: 'RESET', request_key: crypto.randomUUID()
      }, { headers: { 'X-Operator-Session': session } })
      await health.refetch()
    } catch (error: any) {
      const message = error?.response?.data?.detail || error?.message || 'Command could not be confirmed.'
      addLog(message, 'error', error)
      return
    }
    setQueue([])
    setCurrent(null)
    gapRef.current = null
    activeRackRef.current = null
    setCurrentGap(null)
    setActiveRackId(null)
    initialStateResolved.current = true
    setLastCompleted(null)
    setExecutionDialogOpen(false)
    addLog('Operator checked the cabinet · GAP marked unknown; pending commands cleared')

  }

  const hasPendingOpen = (rackId: number) => current?.kind === 'OPEN' && current.rack.id === rackId ||
    queue.some(command => command.kind === 'OPEN' && command.rack.id === rackId)
  const isRackAlreadyActive = (rackId: number) => !current && !queue.length && activeRackRef.current === rackId
  const hasPendingHome = () => current?.kind === 'HOME' || queue.some(command => command.kind === 'HOME')
  const isAlreadyHome = () => !current && !queue.length && !groupVentilated && gapRef.current === homeGap && !activeRackRef.current
  const hardwareSequenceFor = (kind: Command['kind'], rack: Rack): Rack[] => {
    if (isSimulation) return []
    const order = racks.findIndex(item => item.id === rack.id) + 1
    const sequence = kind === 'HOME'
      ? order === 1 ? [1, 2, 3] : order === 2 ? [2, 3] : [3]
      : order === 1 ? [3, 2, 1] : order === 2 ? [3, 2] : [3]
    return sequence.map(index => racks[index - 1]).filter(Boolean)
  }
  const hardwareSequenceAvailable = (sequence: Rack[]) => isSimulation || sequence.every(rack => {
    const cached = device?.hardware_racks?.[hardwareAddress(rack)]
    return !!cached?.hardware_state && cached.hardware_state !== 'ERROR' && !['INVALID_RACK', 'COMMUNICATION_ERROR', 'COMMUNICATION_LOST'].includes(cached?.hardware_error)
  })
  const homeCommandRack = isSimulation ? racks[0] : availableHardwareRacks.find(item => item.id === activeRackRef.current) || availableHardwareRacks[0]
  const homeSequenceReady = !!homeCommandRack && hardwareSequenceAvailable(hardwareSequenceFor('HOME', homeCommandRack))
  const unavailableHardwareRacks = racks.filter(rack => !isHardwareRackUnsupported(rack) && !hardwareSequenceAvailable([rack]))
  const requestCommand = (kind: Command['kind'], rack?: Rack) => {
    if (!ready || !racks.length || confirmation) return
    const selectedRack = rack || homeCommandRack
    if (!selectedRack || isHardwareRackUnsupported(selectedRack)) return
    if (kind === 'HOME' ? hasPendingHome() || isAlreadyHome() : hasPendingOpen(selectedRack.id) || isRackAlreadyActive(selectedRack.id)) return
    const targetGap = kind === 'HOME' ? homeGap : gapForRack(racks.findIndex(item => item.id === selectedRack.id) + 1, rackCount)
    const queuedDestination = queue.at(-1)?.targetGap ?? (current ? current.targetGap : gapRef.current)
    const sequenceRacks = hardwareSequenceFor(kind, selectedRack)
    if (!hardwareSequenceAvailable(sequenceRacks)) {
      addLog('Required ESP32 racks are not connected or have not reported status', 'error')
      return
    }
    setConfirmation({ kind, rack: selectedRack, targetGap, sourceGap: queuedDestination, steps: isSimulation ? makeSteps(racks, queuedDestination, targetGap) : [], sequenceRacks })
  }

  const confirmCommand = () => {
    if (!confirmation || !ready) return
    if (confirmation.kind === 'HOME' ? hasPendingHome() || isAlreadyHome() : hasPendingOpen(confirmation.rack.id) || isRackAlreadyActive(confirmation.rack.id)) {
      addLog('Duplicate command ignored; cabinet is already at the requested state')
      setConfirmation(null)
      return
    }
    setGroupVentilated(false)
    setLastCompleted(null)
    setExecutionDialogOpen(true)
    const sourceGap = queue.at(-1)?.targetGap ?? (current ? current.targetGap : gapRef.current)
    const command: Command = {
      ...confirmation,
      sourceGap,
      steps: isSimulation ? makeSteps(racks, sourceGap, confirmation.targetGap) : [],
      id: crypto.randomUUID(),
      phase: 'QUEUED'
    }
    setQueue(previous => [...previous, command])
    addLog(command.kind === 'HOME' ? 'RETURN_HOME confirmed and added to queue' : `OPEN_RACK ${rackNumber(command.rack)} confirmed and added to queue`)
    setConfirmation(null)
  }

  const telemetryBaselineId = current?.baselineId ?? -1
  const latestTelemetryByRack = new Map<number, any>()
  for (const entry of telemetry.data || []) {
    const previous = latestTelemetryByRack.get(Number(entry.rack_id))
    if (!previous || Number(entry.id) > Number(previous.id)) latestTelemetryByRack.set(Number(entry.rack_id), entry)
  }
  const errorRackIds = new Set([...latestTelemetryByRack.values()]
    .filter((entry: any) => Number(entry.is_endpoint) === 1 && Number(entry.state) === -2)
    .map((entry: any) => Number(entry.rack_id)))
  const lightOnRackIds = mechanical?.lights ? new Set<number>(racks
    .filter(rack => mechanical.lights[String(rack.rack_code)] === true)
    .map(rack => Number(rack.id))) : new Set([...latestTelemetryByRack.values()]
    .filter((entry: any) => Number(entry.is_endpoint) === 1 && Number(entry.state) === 0)
    .map((entry: any) => Number(entry.rack_id)))
  const activeMotion = [...latestTelemetryByRack.values()].filter((entry: any) => Number(entry.is_endpoint) !== 1 &&
    Number(entry.movement_speed) > 0 && [1, 2].includes(Number(entry.state)))
  const ventilationMode = mechanical ? mechanical.system_state === 'VENTILATED' || mechanical.current_command?.action === 'VENTILATE' : groupVentilated || !!ventilation && ['sending', 'waiting', 'success', 'uncertain'].includes(ventilation.phase)
  const ventilationActive = !!ventilation && ['sending', 'waiting'].includes(ventilation.phase)
  const ventilationMovingEvent = ventilationActive
    ? activeMotion.filter((entry: any) => Number(entry.id) > ventilation.baselineId)
      .sort((a: any, b: any) => Number(b.id) - Number(a.id))[0]
    : undefined
  const movingEvent = current && ['SENDING', 'WAITING'].includes(current.phase) && current.baselineId !== undefined
    ? activeMotion.filter((entry: any) => Number(entry.id) > telemetryBaselineId)
      .sort((a: any, b: any) => Number(b.id) - Number(a.id))[0]
    : undefined
  const displayMotionEvent = ventilationMovingEvent || movingEvent
  const observedStep = movingEvent && current?.steps.find(step => Number(step.rack.id) === Number(movingEvent.rack_id))
  const observedRack = movingEvent && racks.find(rack => Number(rack.id) === Number(movingEvent.rack_id))
  const ventilationMovingRack = ventilationMovingEvent && racks.find(rack => Number(rack.id) === Number(ventilationMovingEvent.rack_id))
  const movingOrder = observedRack ? racks.findIndex(rack => rack.id === observedRack.id) + 1 : 0
  const observedTransition = movingEvent && observedRack ? {
    rack: observedRack,
    direction: Number(movingEvent.state) === 1 ? 'LEFT' as const : 'RIGHT' as const,
    fromGap: Number(movingEvent.state) === 1 ? movingOrder - 1 : movingOrder,
    toGap: Number(movingEvent.state) === 1 ? movingOrder : movingOrder - 1
  } : undefined
  const movingStep = observedStep || observedTransition
  const movementProgress = displayMotionEvent ? Math.min(100, Math.max(0, Number(displayMotionEvent.displacement || 0) / 64 * 100)) : 0
  const stepIndex = movingStep && current ? current.steps.findIndex(step => step.rack.id === movingStep.rack.id) : -1
  const overallProgress = displayMotionEvent ? movementProgress : 0
  const wireSpeed = Number(displayMotionEvent?.movement_speed || 0)
  const speedMmPerSecond = isSimulation ? wireSpeed * 100 / 64 : null
  const measuredStepRemaining = wireSpeed > 0 ? Math.max(0, (64 - Number(displayMotionEvent?.displacement || 0)) / wireSpeed) : null
  const futureStepCount = current?.steps.length ? Math.max(0, current.steps.length - Math.max(0, stepIndex) - (displayMotionEvent ? 1 : 0)) : 0
  const remainingSeconds = measuredStepRemaining === null
    ? current?.steps.length ? Math.max(0, current.steps.length - Math.max(0, stepIndex)) * STEP_ESTIMATE_MS / 1000 : null
    : measuredStepRemaining + futureStepCount * STEP_ESTIMATE_MS / 1000
  const telemetryMoving = activeMotion.sort((a: any, b: any) => Number(b.id) - Number(a.id))[0]
  const externalMovingRack = telemetryMoving && racks.find(rack => Number(rack.id) === Number(telemetryMoving.rack_id))
  const hardwareMovingRack = current && !isSimulation
    ? current.sequenceRacks.find(rack => ['OPENING', 'CLOSING'].includes(device?.hardware_racks?.[hardwareAddress(rack)]?.hardware_state))
    : undefined
  const hardwareStepNumber = hardwareMovingRack && current ? current.sequenceRacks.findIndex(rack => rack.id === hardwareMovingRack.id) + 1 : 0
  const displayMovingRack = mechanical ? racks.find(rack => mechanical.racks?.[String(rack.rack_code)]?.is_moving) : !isSimulation && current ? hardwareMovingRack : ventilationMovingRack || movingStep?.rack || observedRack || (!current && externalMovingRack)
  const displayDirection = !isSimulation && current ? current.kind === 'HOME' ? 'CLOSE' : 'OPEN' : ventilationMovingEvent
    ? Number(ventilationMovingEvent.state) === 1 ? 'LEFT' : 'RIGHT'
    : movingStep?.direction || (Number(telemetryMoving?.state) === 1 ? 'LEFT' : Number(telemetryMoving?.state) === 2 ? 'RIGHT' : null)
  const visualGap = mechanical ? mechanical.current_gap : ventilationMode ? null : movingStep && movingEvent ? movingStep.fromGap + (movingStep.toGap - movingStep.fromGap) * movementProgress / 100 : currentGap ?? (device?.device_type === 'IPC' ? homeGap : null)
  const layoutFromGap = movingStep?.fromGap ?? currentGap ?? homeGap
  const gapLeftPercent = visualGap == null ? null : mechanical ? visualGap / 7 * 100 : visualGap * 2 / 13 * 100
<<<<<<< Updated upstream
  // IDLE only means closed once every rack is back against rack 1 (gap at HOME).
  const stateLabel = mechanical ? mechanical.online ? mechanical.system_state === 'IDLE' && mechanical.current_gap !== 6 ? 'GAP_OPEN' : mechanical.system_state : 'Offline' : ventilationMode ? groupVentilated || ventilation?.phase === 'success' ? 'VENTILATED' : ventilation?.phase === 'uncertain' ? 'CHECK' : ventilationMovingEvent ? 'MOVING' : 'VENTILATING' : current?.phase === 'ERROR' ? 'ERROR' : current?.phase === 'SENDING' ? movingEvent ? 'MOVING' : 'SENDING' : current?.phase === 'WAITING' ? (current.kind === 'HOME' ? 'RETURNING_HOME' : movingEvent ? 'MOVING' : 'WAITING') : displayMovingRack ? 'MOVING' : activeRackId ? 'OPEN' : 'IDLE'
=======
  const stateLabel = mechanical ? mechanical.online ? mechanical.system_state : 'Offline' : ventilationMode ? groupVentilated || ventilation?.phase === 'success' ? 'VENTILATED' : ventilation?.phase === 'uncertain' ? 'CHECK' : ventilationMovingEvent ? 'MOVING' : 'VENTILATING' : current?.phase === 'ERROR' ? 'ERROR' : current?.phase === 'SENDING' ? movingEvent || hardwareMovingRack ? 'MOVING' : 'SENDING' : current?.phase === 'WAITING' ? (current.kind === 'HOME' ? 'RETURNING_HOME' : movingEvent || hardwareMovingRack ? 'MOVING' : 'WAITING') : displayMovingRack ? 'MOVING' : activeRackId ? 'OPEN' : 'IDLE'
>>>>>>> Stashed changes
  const stateColor = stateLabel === 'ERROR' || stateLabel === 'CHECK' ? 'error' : stateLabel === 'MOVING' || stateLabel === 'RETURNING_HOME' || stateLabel === 'SENDING' || stateLabel === 'VENTILATING' ? 'warning' : stateLabel === 'OPEN' || stateLabel === 'VENTILATED' ? 'success' : 'default'
  const rackNumber = (rack: Rack) => racks.findIndex(item => item.id === rack.id) + 1
  const currentActiveOrder = activeRackId ? racks.findIndex(rack => rack.id === activeRackId) : -1
  const currentOpen = current?.targetGap ?? queue[0]?.targetGap ?? gapRef.current

  return <Stack className="rack-operation-panel" spacing={1.25}>
    <SimulationResumeDialog tracking={faultVisible ? null : resuming} state={mechanical} online={recoveryOnline} onClose={() => setResuming(null)} />
    <MaintenanceNotice cabinetIndex={mechanical?.cabinet_index ?? racks[0]?.cabinet_index} />
    <SimulationFaultDialog incident={incident} ready={recoveryReady || recoveryBusy && recoveryOnline && !!fault?.cleared && mechanical?.system_state === 'RECOVERING'} online={recoveryOnline}
      canResume={canRecover && (mechanical?.allowed_actions || []).includes('RESUME')}
      canHome={canRecover && (mechanical?.allowed_actions || []).includes('HOME')}
      busy={recoveryBusy} action={pendingRecovery?.action} error={recoveryError}
      onRecover={action => void performRecovery(action)} />
    <Paper className="rack-operation-main" variant="outlined" sx={{ p: 1.5, borderRadius: 3 }}>
      <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" spacing={1.25} sx={{ mb: 1.25 }}>
        <Box>
          <Typography variant="subtitle1" component="h2" fontWeight={750} title={uiText("Mỗi lần di chuyển một rack · Rack 1 và 2 dùng chung lối đi.")}>{uiText("Rack operation")}</Typography>

        </Box>
        <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
          {isSimulation && canOperate && <Button size="small" variant="outlined" disabled={!cabinetActive || checkBusy || !connected} onClick={() => void checkFaults()}>{checkBusy ? uiText('Checking faults…') : uiText('Check faults')}</Button>}
          {canOperate && utilities && <Box component="fieldset" disabled={!ready || !!current || queue.length > 0 || !!confirmation} sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>{utilities(!ready || !!current || queue.length > 0 || !!confirmation)}</Box>}
        </Stack>
      </Stack>
      {(health.isError || telemetry.isError) && <Alert severity="error" sx={{ mb: 1.5 }}>{uiText("Không đọc được trạng thái tại thiết bị/telemetry. Lệnh vận hành đã bị khóa.")}</Alert>}
      {recoveryError && !faultVisible && <Alert severity="error" sx={{ mb: 1.5 }}>{errorText(recoveryError)}</Alert>}
      {!connected && <Alert severity="warning" sx={{ mb: 1.5 }}>{uiText("Serial mất kết nối. Không thể gửi lệnh tới rack.")}</Alert>}
      {device?.device_type === 'IPC' && device?.hardware_commands_supported === false && <Alert severity="info" sx={{ mb: 1.5 }}>{uiText("IPC firmware currently supports telemetry only. Device commands are unavailable.")}</Alert>}
      {device?.device_type === 'IPC' && racks.some(isHardwareRackUnsupported) && <Alert severity="info" sx={{ mb: 1.5 }}>{getLanguage() === 'vi' ? 'Sơ đồ IPC có 6 rack; cấu hình phần cứng hiện chỉ có ESP32 cho R1–R3. R4–R6 được hiển thị nhưng chưa thể điều khiển.' : 'The IPC layout has six racks; this hardware setup has ESP32 controllers for R1–R3 only. R4–R6 are shown but cannot be controlled.'}</Alert>}
      {device?.device_type === 'IPC' && device?.hardware_racks?.[1]?.last_confirmed_state && (!connected || device.hardware_racks[1].position_stale) &&
        <Alert severity="info" sx={{ mb: 1.5 }}>{getLanguage() === 'vi' ? 'Đang giữ trạng thái đóng/mở đã xác nhận gần nhất; chờ ESP32 xác nhận vị trí hiện tại.' : 'Showing the last confirmed rack position; waiting for ESP32 to confirm the current position.'}</Alert>}
      {isSimulation && !simulationAvailable && <Alert severity="error" sx={{ mb: 1.5 }}>{uiText("Simulation unavailable. GAP commands are disabled.")}</Alert>}
<<<<<<< Updated upstream
      {racks.length !== 6 && <Alert severity="warning" sx={{ mb: 1.5 }}>{uiText("Cần đúng 6 rack theo thứ tự địa chỉ để dùng sơ đồ GAP. tủ hiện có")} {displayNumber(racks.length)} rack.</Alert>}
      {blocked && <Alert severity="info" sx={{ mb: 1.5 }}>{uiText("Điều khiển GAP tạm khóa trong khi thao tác tủ khác đang chạy.")}</Alert>}
=======
      {device?.device_type === 'IPC' && !topologyValid && <Alert severity="warning" sx={{ mb: 1.5 }}>{getLanguage() === 'vi' ? `IPC cần đúng 6 rack theo thứ tự địa chỉ. Cấu hình hiện có ${sortedRacks.length} rack; điều khiển đã khóa đến khi đồng bộ đúng topology.` : `IPC requires exactly six racks in address order. The current configuration has ${sortedRacks.length}; controls are locked until topology is corrected.`}</Alert>}
      {device?.device_type === 'IPC' && topologyValid && unavailableHardwareRacks.length > 0 && <Alert severity="info" sx={{ mb: 1.5 }}>{getLanguage() === 'vi' ? `Đang chờ trạng thái ESP32 cho ${unavailableHardwareRacks.map(rack => `R${rackNumber(rack)}`).join(', ')}. Các lệnh cần những rack này đang khóa.` : `Waiting for ESP32 status from ${unavailableHardwareRacks.map(rack => `R${rackNumber(rack)}`).join(', ')}. Commands requiring them are disabled.`}</Alert>}
      {blocked && <Alert severity="info" sx={{ mb: 1.5 }}>{uiText("Điều khiển GAP tạm khóa trong khi thao tác cabinet khác đang chạy.")}</Alert>}
>>>>>>> Stashed changes
      {!isSimulation && current?.phase === 'ERROR' && <Alert severity="error" sx={{ mb: 1.5 }} action={<Button color="inherit" size="small" startIcon={<StopCircle />} onClick={resetLocalOperation}>{uiText("I checked · reset")}</Button>}>
        {errorText(current.error)} {uiText("Các lệnh đang chờ không được tự gửi tiếp.")} </Alert>}

      <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5}>
        <Box className="rack-operation-map" sx={{ flex: 1.6, minWidth: 0, p: 1.25, borderRadius: 2, bgcolor: '#f7fafb' }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="subtitle2" fontWeight={750}>{ventilationMode ? uiText('Thông gió · 5 khoảng hở') : uiText('Sơ đồ rack & lối đi')}</Typography>
            <Chip size="small" color={stateColor as any} label={uiText(stateLabel)} />
          </Stack>
          <Box aria-label={uiText("Six-rack GAP arrangement")} sx={{ position: 'relative', width: '100%', height: { xs: 100, sm: 120 }, mb: 1 }}>
            {racks.map((rack, index) => {
              const physical = mechanical?.racks?.[String(rack.rack_code)]
              const isMoving = physical ? !mechanicalLocked && physical.is_moving : displayMovingRack?.id === rack.id
              const isActive = activeRackId === rack.id
              const isError = physical ? ['ERROR', 'RECOVERING', 'STOPPED'].includes(physical.access_state) : errorRackIds.has(Number(rack.id))
              const isLightOn = lightOnRackIds.has(Number(rack.id))
              const isSpread = groupVentilated || ventilationMode && ventilation?.completedRackIds.includes(Number(rack.id))
              const isTarget = currentOpen !== null && currentOpen !== undefined && currentOpen === gapForRack(index + 1, rackCount) && current?.kind !== 'HOME'
              const startUnits = rackPositionUnits(index, layoutFromGap)
              const endUnits = movingStep?.rack.id === rack.id ? rackPositionUnits(index, movingStep.toGap) : startUnits
              const rackLeft = startUnits + (endUnits - startUnits) * movementProgress / 100
              const rackState = physical ? mechanical.online ? physical.access_state : 'Offline' : isError ? 'ERROR' : isMoving ? !isSimulation ? `MOVING ${displayDirection || ''}` : `MOVING ${displayDirection || ''} · ${Math.round(movementProgress)}%` : isSpread ? 'SPREAD' : ventilationMode ? 'WAITING' : isActive ? 'ACTIVE' : 'IDLE'
              const rackWidth = physical ? 100 / 7 : ventilationMode ? 500 / 35 : 200 / 13
              const rackLeftPercent = physical ? physical.position_mm / 700 * 100 : ventilationMode ? index * 6 / 35 * 100 : rackLeft / 13 * 100
              return <Box key={rack.id} title={localeTemplate("Rack {0}: {1}{2}", index + 1, uiText(rackState), isLightOn ? uiText(' · LIGHT ON') : '')} sx={{
                position: 'absolute', left: `${rackLeftPercent}%`, top: 0, width: `${rackWidth}%`, height: '100%',
                px: { xs: 0.35, sm: 0.7 }, py: { xs: 0.45, sm: 0.65 }, border: '1px solid', borderRadius: 2,
                borderColor: isError ? 'error.main' : isMoving ? 'warning.main' : isActive ? 'success.main' : isTarget ? 'primary.main' : 'divider',
                bgcolor: isError ? '#fff1f0' : isMoving || isLightOn ? '#fff7e9' : isActive || isSpread ? '#eef8f1' : '#f7fafb',
                transition: 'left 120ms linear, border-color 160ms ease, background-color 160ms ease',
                boxShadow: isMoving ? 1 : 0, zIndex: isMoving ? 2 : 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', overflow: 'hidden'
              }}>
                {isLightOn && <Box aria-label={uiText("Rack {0} light on", index + 1)} sx={{ position: 'absolute', top: 4, right: 4, width: 7, height: 7, borderRadius: '50%', bgcolor: 'warning.main', boxShadow: '0 0 0 2px rgba(237, 108, 2, 0.16)' }} />}
                <Typography variant="subtitle2" fontWeight={800} sx={{ fontSize: { xs: 14, sm: 19 }, lineHeight: 1.1 }}>R{index + 1}</Typography>
                <Typography variant="caption" color={isError ? 'error.main' : isMoving ? 'warning.dark' : isActive ? 'success.dark' : 'text.secondary'} noWrap sx={{ fontSize: { xs: 11, sm: 14 }, lineHeight: 1.2, mt: 0.5 }}>
                  {uiText(rackState)}
                </Typography>
              </Box>
            })}
            {ventilationMode ? racks.slice(0, 5).map((rack, index) => <Box key={`vent-gap-${rack.id}`} title={uiText("Ventilation gap {0} · 20 mm", index + 1)} aria-label={uiText("Ventilation gap {0}", index + 1)} sx={{
              position: 'absolute', left: `${(index * 6 + 5) / 35 * 100}%`, top: 0, bottom: 0, width: `${100 / 35}%`,
              border: '1px dashed', borderColor: 'info.main', bgcolor: 'rgba(2, 136, 209, 0.10)', borderRadius: 0.5,
              zIndex: 3, display: 'grid', placeItems: 'center', pointerEvents: 'none'
            }}><Typography variant="caption" fontWeight={750} color="info.dark" sx={{ fontSize: { xs: 9, sm: 11 }, writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>{uiText("GAP")}</Typography></Box>)
              : gapLeftPercent !== null && <Box title={uiText("ACCESS GAP · {0}", uiText(formatGap(currentGap, rackCount, homeGap)))} aria-label={uiText("Current access gap: {0}", uiText(formatGap(currentGap, rackCount, homeGap)))} sx={{
                position: 'absolute', left: `${gapLeftPercent}%`, top: 0, bottom: 0, width: `${mechanical ? 100 / 7 : 100 / 13}%`,
                border: '1px dashed', borderColor: 'info.main', borderRadius: 0.6, bgcolor: 'rgba(2, 136, 209, 0.10)',
                transition: 'left 120ms linear', zIndex: 3, display: 'grid', placeItems: 'center', pointerEvents: 'none'
              }}><Typography variant="caption" fontWeight={800} color="info.dark" sx={{ fontSize: { xs: 10, sm: 12 }, writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>{uiText("GAP")}</Typography></Box>}
          </Box>
          <Stack direction="row" spacing={{ xs: 0.75, sm: 1.5 }} useFlexGap flexWrap="wrap" alignItems="center" sx={{ minHeight: 24, px: 0.5, py: 0.35, borderRadius: 0.75, bgcolor: 'action.hover' }}>
            <Typography variant="caption" noWrap><b>{uiText("Active:")}</b> {ventilationMode ? '—' : activeRackId ? `R${currentActiveOrder + 1}` : '—'}</Typography>
            <Typography variant="caption" noWrap><b>{uiText("GAP:")}</b> {ventilationMode ? uiText('5 × 20 mm · even spacing') : uiText(formatGap(currentGap, rackCount, homeGap))}</Typography>
            <Typography variant="caption" noWrap><b>{uiText("State:")}</b> {uiText(stateLabel)}</Typography>
            {displayMovingRack && <Typography variant="caption" noWrap color="warning.dark"><b>{uiText("Moving:")}</b> R{rackNumber(displayMovingRack)} {uiText(displayDirection)}{!isSimulation && current ? ` · ${getLanguage() === 'vi' ? `bước ${hardwareStepNumber}/${current.sequenceRacks.length}` : `step ${hardwareStepNumber}/${current.sequenceRacks.length}`}` : ` · ${Math.round(movementProgress)}%`}</Typography>}
            {current && <Typography variant="caption" noWrap color="text.secondary">
              {remainingSeconds !== null ? uiText("~{0} s left", formatNumber(remainingSeconds, { minimumFractionDigits: 1, maximumFractionDigits: 1 })) : current.sourceGap === current.targetGap ? uiText('No movement') : uiText('Awaiting telemetry')}
              {movingEvent ? ` · ${speedMmPerSecond !== null ? `~${formatNumber(speedMmPerSecond, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mm/s · 100 mm` : uiText("speed {0}", formatNumber(wireSpeed, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}` : ''}
            </Typography>}
          </Stack>
          {current && <LinearProgress variant="determinate" value={overallProgress} sx={{ mt: 0.45, height: 3, borderRadius: 3 }} />}
          {ventilation && <Box sx={{ mt: 0.75 }}>
            <Stack direction="row" justifyContent="space-between" spacing={1}>
              <Typography variant="caption" fontWeight={750} noWrap>
                {ventilation.phase === 'success' ? uiText('All racks evenly spaced') : ventilation.phase === 'uncertain' ? uiText('Ventilation needs inspection') : ventilationMovingRack ? uiText("Moving R{0} {1} · {2}%", rackNumber(ventilationMovingRack), uiText(displayDirection), Math.round(movementProgress)) : uiText('Distributing racks for ventilation')}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap>{displayNumber(ventilation.completedRackIds.length)}{uiText("/6 rack commands complete")}</Typography>
            </Stack>
            <Typography variant="caption" color="text.secondary" display="block">{uiText("Target: six racks · five 20 mm gaps · access aisle unavailable during ventilation")}{ventilationMovingEvent && wireSpeed > 0 ? ` · ${speedMmPerSecond !== null ? `~${formatNumber(speedMmPerSecond, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mm/s` : uiText("speed {0}", formatNumber(wireSpeed, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}` : ''}</Typography>
            <LinearProgress variant="determinate" value={ventilation.completedRackIds.length / 6 * 100} sx={{ mt: 0.35, height: 3, borderRadius: 3 }} />
          </Box>}
        </Box>

        <Box className="rack-operation-controls" sx={{ flex: 1, minWidth: { xs: 0, lg: 290 }, borderLeft: { lg: '1px solid' }, borderColor: { lg: 'divider' }, pl: { lg: 1.5 } }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="subtitle2" fontWeight={750}>{uiText("Mở rack")}</Typography>
<Chip size="small" label={current ? `${current.kind === 'HOME' ? uiText('RETURN_HOME') : `R${rackNumber(current.rack)}`} / ${uiText(current.phase)} / ${uiText("Queue")} ${queue.length}` : `${uiText("Queue")} ${queue.length}`} color={current?.phase === 'ERROR' ? 'error' : current ? 'info' : 'default'} variant="outlined" />
          </Stack>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 0.75 }}>
            {canOperate && racks.map((rack, index) => {
              const duplicateOpen = hasPendingOpen(rack.id)
              const alreadyActive = isRackAlreadyActive(rack.id)
              const unsupported = isHardwareRackUnsupported(rack)
              const sequenceReady = hardwareSequenceAvailable(hardwareSequenceFor('OPEN', rack))
              const disabled = !ready || !!current?.error || !!confirmation || duplicateOpen || alreadyActive || unsupported || !sequenceReady
              return <Button key={rack.id} size="small" aria-label={uiText("Open R{0}", index + 1)} title={unsupported ? (getLanguage() === 'vi' ? `Firmware không hỗ trợ Rack ${index + 1}` : `Firmware does not support Rack ${index + 1}`) : duplicateOpen ? uiText("Rack {0} already has an open command pending", index + 1) : alreadyActive ? uiText("Rack {0} is already active", index + 1) : uiText("Open Rack {0}", index + 1)} color={duplicateOpen ? 'info' : activeRackId === rack.id ? 'success' : 'primary'} variant={activeRackId === rack.id || duplicateOpen ? 'contained' : 'outlined'} disabled={disabled} onClick={() => requestCommand('OPEN', rack)} sx={{ minWidth: 0, minHeight: 36, px: 0.25, py: 0, fontSize: 14, fontWeight: 700, borderRadius: 2, boxShadow: 'none' }}>
                R{index + 1}
              </Button>
            })}
          </Box>
          <Box className="rack-operation-status" sx={{ mt: 1.25, p: 1.25, bgcolor: '#f7fafb', borderRadius: 2, border: '1px solid', borderColor: 'divider' }}>
            <Typography variant="subtitle2" fontWeight={750} sx={{ mb: 0.75 }}>{uiText('Operation status')}</Typography>
            <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)', columnGap: 1, rowGap: 0.5 }}>
              {[
                [uiText('Current action'), mechanical?.current_command?.action || (current ? current.kind === 'HOME' ? 'HOME' : 'OPEN' : ventilationActive ? 'VENTILATE' : '—')],
                [uiText('Selected rack'), confirmation?.kind === 'OPEN' ? `R${rackNumber(confirmation.rack)}` : current && current.kind !== 'HOME' ? `R${rackNumber(current.rack)}` : activeRackId ? `R${currentActiveOrder + 1}` : '—'],
                [uiText('GAP:'), ventilationMode ? uiText('5 × 20 mm · even spacing') : uiText(formatGap(currentGap, rackCount, homeGap))],
                [uiText('Movement state'), uiText(stateLabel)],
                [uiText('Queue'), String(queue.length)]
              ].map(([label, value]) => <Box key={label} sx={{ display: 'contents' }}><Typography component="dt" variant="body2" color="text.secondary">{label}</Typography><Typography component="dd" variant="body2" fontWeight={650} sx={{ m: 0, textAlign: 'right', overflowWrap: 'anywhere' }}>{value}</Typography></Box>)}
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75, pt: 0.75, borderTop: '1px solid', borderColor: 'divider' }}>{uiText('Light: Auto')}</Typography>
          </Box>
<<<<<<< Updated upstream
          {canOperate && <Tooltip title={isAlreadyHome() ? uiText('The cabinet is already at HOME') : hasPendingHome() ? uiText('A HOME command is already pending') : !ready ? uiText('Check the cabinet before retrying.') : uiText('Return Home')}><Box><Button fullWidth variant="outlined" color="primary" startIcon={<Home />} title={isAlreadyHome() ? uiText('The cabinet is already at HOME') : hasPendingHome() ? uiText('A HOME command is already pending') : uiText('Return Home')} disabled={!ready || !!current?.error || !!confirmation || hasPendingHome() || isAlreadyHome()} onClick={() => requestCommand('HOME')} sx={{ mt: 1.25, minHeight: 38, borderRadius: 2, fontWeight: 700, '&.Mui-disabled': { bgcolor: '#f1f4f5', color: 'text.secondary', borderColor: '#ccd8dc' } }}> {uiText("Return Home · GAP right of R6")} </Button></Box></Tooltip>}
=======
          <Tooltip title={isAlreadyHome() ? uiText('The cabinet is already at HOME') : hasPendingHome() ? uiText('A HOME command is already pending') : !ready || !homeSequenceReady ? uiText('Check the cabinet before retrying.') : uiText('Return Home')}><Box><Button fullWidth variant="outlined" color="primary" startIcon={<Home />} title={isAlreadyHome() ? uiText('The cabinet is already at HOME') : hasPendingHome() ? uiText('A HOME command is already pending') : uiText('Return Home')} disabled={!ready || !homeSequenceReady || !!current?.error || !!confirmation || hasPendingHome() || isAlreadyHome()} onClick={() => requestCommand('HOME')} sx={{ mt: 1.25, minHeight: 38, borderRadius: 2, fontWeight: 700, '&.Mui-disabled': { bgcolor: '#f1f4f5', color: 'text.secondary', borderColor: '#ccd8dc' } }}> {getLanguage() === 'vi' ? `Về HOME · bên phải R${homeGap}` : `Return Home · GAP right of R${homeGap}`} </Button></Box></Tooltip>
>>>>>>> Stashed changes

          {!canOperate && <Typography variant="caption" color="warning.main" display="block" sx={{ mt: 1 }}>{uiText("Operator permission is required.")}</Typography>}
        </Box>
      </Stack>
    </Paper>

    <Dialog className="cabinet-operation-dialog" open={!!confirmation} onClose={() => setConfirmation(null)} maxWidth="xs" fullWidth>
      <Box sx={{ position: 'absolute', top: 16, right: 18 }}><LanguageSelector /></Box>
      <DialogTitle sx={{ pb: 0.5, pr: 8, fontWeight: 750 }}>{uiText("Confirm rack movement")}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.25} sx={{ pt: 0.5 }}>
          <Typography variant="body1" fontWeight={700}>
            {confirmation?.kind === 'HOME' ? uiText('Return GAP to HOME') : uiText("Open Rack {0}", confirmation ? rackNumber(confirmation.rack) : '')}
          </Typography>
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
            <Chip size="small" variant="outlined" label={uiText("Current: {0}", formatGap(confirmation?.sourceGap ?? null, rackCount, homeGap))} />
            <Chip size="small" color="info" variant="outlined" label={uiText("Target: {0}", formatGap(confirmation?.targetGap ?? null, rackCount, homeGap))} />
          </Stack>
          {!isSimulation ? (
            <Box>
              <Alert severity="info">{getLanguage() === 'vi' ? `ESP32 Master sẽ điều khiển tuần tự: ${confirmation?.sequenceRacks.map(item => `R${rackNumber(item)}`).join(' → ')}. Chỉ chuyển bước khi rack hiện tại xác nhận công tắc hành trình.` : `ESP32 Master will operate racks in order: ${confirmation?.sequenceRacks.map(item => `R${rackNumber(item)}`).join(' → ')}. Each step waits for limit-switch confirmation.`}</Alert>
              <Stack spacing={0.35} sx={{ mt: 0.75 }}>
                {confirmation?.sequenceRacks.map((item, index) => <Typography key={item.id} variant="body2">{index + 1}. Rack {rackNumber(item)} · {confirmation.kind === 'HOME' ? 'CLOSE' : 'OPEN'}</Typography>)}
              </Stack>
            </Box>
          ) : confirmation?.sourceGap === confirmation?.targetGap ? (
            <Alert severity="info">{uiText("No rack movement is needed. Only the active rack will change.")}</Alert>
          ) : confirmation?.sourceGap === null ? (
            <Alert severity="warning">{uiText("Current GAP is unknown. Confirm only after checking the cabinet state.")}</Alert>
          ) : confirmation?.steps.length ? (
            <Box>
              <Typography variant="caption" color="text.secondary">{uiText("MOVEMENT PLAN ·")} {displayNumber(confirmation.steps.length)} {uiText("step")}{confirmation.steps.length === 1 ? '' : 's'} {uiText("· approximately")} {confirmation.steps.length * 4.5}s</Typography>
              <Stack spacing={0.5} sx={{ mt: 0.5 }}>
                {confirmation.steps.map((step, index) => <Typography key={`${step.rack.id}-${step.fromGap}`} variant="body2">
                  {index + 1}{localeText(". Rack")}{" "}{rackNumber(step.rack)} {uiText(step.direction)}{" "}{localeText("· GAP")}{" "}{step.fromGap} → {step.toGap}
                </Typography>)}
              </Stack>
            </Box>
          ) : <Typography variant="body2" color="text.secondary">{uiText("No rack movement is expected.")}</Typography>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 2, pb: 2 }}>
        <Button onClick={() => setConfirmation(null)}>{uiText("Cancel")}</Button>
        <Button variant="contained" disabled={!ready} onClick={confirmCommand}> {uiText("Confirm")} {confirmation?.kind === 'HOME' ? uiText('Return Home') : uiText("Open Rack {0}", confirmation ? rackNumber(confirmation.rack) : '')}
        </Button>
      </DialogActions>
    </Dialog>

    <Dialog className="cabinet-operation-dialog" open={executionDialogOpen} onClose={() => setExecutionDialogOpen(false)} maxWidth="sm" fullWidth>
      <Box sx={{ position: 'absolute', top: 16, right: 18 }}><LanguageSelector /></Box>
      <DialogTitle sx={{ pr: 8, fontWeight: 750 }}>
        {current?.phase === 'ERROR' ? uiText('Operation needs attention') : current ? current.kind === 'HOME' ? uiText('Returning GAP to HOME') : uiText("Opening Rack {0}", rackNumber(current.rack)) : uiText('Operation complete')}
      </DialogTitle>
      <DialogContent>
        {current?.phase === 'ERROR' ? <Alert severity="error">{errorText(current.error)} {uiText("Check the cabinet before retrying.")}</Alert> : current ? (
          <Stack spacing={1.25} sx={{ py: 0.5 }}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              <CircularProgress size={24} />
              <Box>
                <Typography variant="body2" fontWeight={700}>
                  {current.phase === 'SENDING' ? (isSimulation ? uiText('Sending command to IPCSIM…') : (getLanguage() === 'vi' ? 'Đang gửi chuỗi lệnh đến ESP32 Master…' : 'Sending sequence command to ESP32 Master…')) : displayMovingRack ? uiText("Moving Rack {0} {1}", rackNumber(displayMovingRack), uiText(displayDirection)) : (isSimulation ? uiText('Waiting for simulation telemetry…') : (getLanguage() === 'vi' ? 'Đang chờ ESP32 xác nhận rack tiếp theo…' : 'Waiting for the next ESP32 rack confirmation…'))}
                </Typography>
                <Typography variant="caption" color="text.secondary">
<<<<<<< Updated upstream
                  {current.phase === 'SENDING' ? uiText('The command is being delivered over Serial.') : displayMovingRack ? `${Math.round(movementProgress)}% · ${remainingSeconds !== null ? uiText("~{0} s remaining", formatNumber(remainingSeconds, { minimumFractionDigits: 1, maximumFractionDigits: 1 })) : uiText('movement in progress')}` : uiText('Success appears after the target endpoint is confirmed.')}
=======
                  {current.phase === 'SENDING' ? uiText('The command is being delivered over Serial.') : displayMovingRack && isSimulation ? `${Math.round(movementProgress)}% · ${remainingSeconds !== null ? uiText("~{0} s remaining", remainingSeconds.toFixed(1)) : uiText('movement in progress')}` : isSimulation ? uiText('Success appears after the target endpoint is confirmed.') : (getLanguage() === 'vi' ? `Master thực hiện lần lượt ${current.sequenceRacks.map(item => `R${rackNumber(item)}`).join(' → ')}; chờ xác nhận endpoint cuối.` : `Master runs ${current.sequenceRacks.map(item => `R${rackNumber(item)}`).join(' → ')} in order and waits for the final endpoint.`)}
>>>>>>> Stashed changes
                </Typography>
              </Box>
            </Stack>
            <LinearProgress variant={!isSimulation && current.phase === 'WAITING' ? 'indeterminate' : 'determinate'} value={current.phase === 'SENDING' ? 0 : current.steps.length ? Math.min(99, ((Math.max(0, stepIndex) + movementProgress / 100) / current.steps.length) * 100) : 0} sx={{ height: 6, borderRadius: 4 }} />
            <Typography variant="caption" color="text.secondary">
              {current.kind === 'HOME' ? uiText("Target: {0}", formatGap(homeGap, rackCount, homeGap)) : uiText("Target: Rack {0} · {1}", rackNumber(current.rack), formatGap(current.targetGap, rackCount, homeGap))}
              {queue.length ? uiText(" · {0} command{1} waiting", queue.length, queue.length === 1 ? '' : 's') : ''}
            </Typography>
          </Stack>
        ) : lastCompleted ? (
          <Stack alignItems="center" spacing={1.25} sx={{ py: 2, textAlign: 'center' }}>
            <CheckCircle color="success" sx={{ fontSize: 48 }} />
            <Typography variant="h6" fontWeight={750}>{lastCompleted.kind === 'HOME' ? uiText('Returned Home successfully') : uiText("Rack {0} opened successfully", rackNumber(lastCompleted.rack))}</Typography>
            <Typography variant="body2" color="text.secondary">{isSimulation ? uiText("Simulation endpoint telemetry confirmed the operation.") : (getLanguage() === 'vi' ? 'ESP32 đã xác nhận trạng thái tại công tắc hành trình.' : 'ESP32 confirmed the limit-switch endpoint.')}</Typography>
          </Stack>
        ) : <Typography variant="body2" color="text.secondary">{uiText("Command queued and waiting to start.")}</Typography>}
      </DialogContent>
      <DialogActions>
        {!isSimulation && current?.phase === 'ERROR' ? <Button color="error" onClick={resetLocalOperation}>{uiText("I checked · reset")}</Button> : <Button onClick={() => setExecutionDialogOpen(false)}>{current ? uiText('Continue in background') : uiText('Done')}</Button>}
      </DialogActions>
    </Dialog>

    <Paper className="rack-operation-history" variant="outlined" sx={{ p: 1.5, borderRadius: 3 }}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5}>
        <Box sx={{ flex: 1 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="subtitle2" fontWeight={750}>{uiText("Hàng đợi lệnh")}</Typography>
            <Chip size="small" label={uiText("{0} waiting", queue.length)} color={queue.length ? 'warning' : 'default'} variant="outlined" />
          </Stack>
          <Stack spacing={0.5}>
            {current && <Stack direction="row" justifyContent="space-between" sx={{ px: 1, py: 0.6, bgcolor: 'action.hover', borderRadius: 0.75 }}>
              <Typography variant="body2">{current.kind === 'HOME' ? uiText('RETURN_HOME') : `OPEN_RACK ${rackNumber(current.rack)}`}</Typography>
              <Chip size="small" label={uiText(current.phase)} color={current.phase === 'ERROR' ? 'error' : 'info'} />
            </Stack>}
            {queue[0] && <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1, py: 0.6 }}><Typography variant="body2">{queue[0].kind === 'HOME' ? uiText('RETURN_HOME') : `OPEN_RACK ${rackNumber(queue[0].rack)}`}</Typography><Chip size="small" label={uiText('Queued')} variant="outlined" /></Stack>}
          <Box component="details"><Box component="summary" sx={{ cursor: 'pointer', display: queue.length > 1 ? 'list-item' : 'none' }}>{uiText("Queue")} {displayNumber(queue.length)}</Box>
            {queue.slice(1).map((command, index) => <Stack key={command.id} direction="row" justifyContent="space-between" sx={{ px: 1, py: 0.6 }}>
              <Typography variant="body2">{index + 2}. {command.kind === 'HOME' ? uiText('RETURN_HOME') : `OPEN_RACK ${rackNumber(command.rack)}`}</Typography>
              <Chip size="small" label={command.steps.length ? uiText("{0} movement step{1}", command.steps.length, command.steps.length === 1 ? '' : 's') : command.sourceGap === command.targetGap ? uiText('No movement') : uiText('GAP unknown')} variant="outlined" />
            </Stack>)}
            </Box>
            {!current && !queue.length && <Typography variant="body2" color="text.secondary">{uiText("No command waiting.")}</Typography>}
          </Stack>
        </Box>
        <Box sx={{ flex: 1, borderLeft: { md: '1px solid' }, borderColor: { md: 'divider' }, pl: { md: 2 } }}>
            {logs.length > 0 && <Typography variant="body2" color={logs.at(-1)?.tone === 'error' ? 'error.main' : 'text.secondary'} sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>[{formatTimeShort(logs.at(-1)?.time)}] {logs.at(-1)?.tone === 'error' ? errorText(logs.at(-1)?.failure || logs.at(-1)?.message) : uiText(logs.at(-1)!.message)}</Typography>}
          <Box component="details"><Box component="summary" sx={{cursor:'pointer',mb:1}}><Typography component="span" variant="subtitle2" fontWeight={750}>{uiText("Nhật ký thao tác")}</Typography></Box>
          <Box sx={{ maxHeight: 140, overflowY: 'auto', fontFamily: 'monospace' }}>
            {(recoveryHistory.data || []).filter((entry: any) => entry.cabinet_index === mechanical?.cabinet_index).slice(0, 30).map((entry: any) => <Typography key={`recovery-${entry.id}`} variant="caption" display="block" color={entry.event.includes('error') || entry.event.includes('fault') ? 'error.main' : 'text.secondary'}>[{formatTimeShort(entry.timestamp)}] {systemText(entry.event, 'event')}</Typography>)}
            {logs.map(entry => <Typography key={entry.id} variant="caption" display="block" color={entry.tone === 'error' ? 'error.main' : entry.tone === 'success' ? 'success.dark' : 'text.secondary'}>
              [{formatTimeShort(entry.time)}] {entry.tone === 'error' ? entry.message.startsWith('ERROR · ') ? `${uiText('ERROR')} · ${errorText(entry.failure || entry.message.slice(8))}` : errorText(entry.failure || entry.message) : uiText(entry.message)}
            </Typography>)}
            {!logs.length && <Typography variant="body2" color="text.secondary">{uiText("Operation events will appear here.")}</Typography>}
            <div ref={logEnd} />
          </Box></Box>
        </Box>
      </Stack>
    </Paper>
  </Stack>
}
