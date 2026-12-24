import { formatNumber as displayNumber } from "../i18n";
import { t as localeTemplate } from "../i18n";
import { t as uiText, errorText, statusText, useLanguage } from '../i18n';
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { cabinetAPI } from '@api/cabinet'
import { Alert, Avatar, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Divider, LinearProgress, Skeleton, Snackbar, Stack, Typography } from '@mui/material'
import { Air, ArrowBack, CheckCircle, ErrorOutline, Lightbulb, Lock, LockOpen } from '@mui/icons-material'
import api from '@api/client'
import { systemAPI } from '@api/system'
import { RackOperationPanel } from '@components/RackOperationPanel'
import { alpha } from '@mui/material/styles'

type CabinetOperation = {
  kind: 'OPEN' | 'CLOSE' | 'VENTILATE' | 'LIGHT'
  racks: any[]
  requestKey: string
}

interface CabinetDetailProps {
  cabinetId?: string
  session: string
  permissions: string[]
  onSessionExpired: () => void
}

export const CabinetDetail = ({ session, permissions, onSessionExpired, cabinetId }: CabinetDetailProps) => {
  useLanguage();
  const params = useParams(), navigate = useNavigate()
  const id = cabinetId || params.id
  const queryClient = useQueryClient()
  const cabinetStatus = useQuery({ queryKey: ['cabinets', 'list'], queryFn: async () => (await cabinetAPI.list()).data, refetchInterval: 2000 })
  const cabinet = cabinetStatus.data?.find((entry: any) => String(entry.id) === id)
  const cabinetActive = !cabinetStatus.isError && String(cabinet?.status || '').toLowerCase() === 'active'
  const cabinetActiveRef = useRef(cabinetActive)
  cabinetActiveRef.current = cabinetActive
  const [operation, setOperation] = useState<CabinetOperation | null>(null)
  const [operationBusy, setOperationBusy] = useState(false)
  const dispatchingRef = useRef(false)
  const [operationPhase, setOperationPhase] = useState<'confirm' | 'sending' | 'waiting' | 'success' | 'sent' | 'uncertain'>('confirm')
  const [baselineOperationId, setBaselineOperationId] = useState(0)
  const [operationError, setOperationError] = useState<any>('')
  const [sentRackIds, setSentRackIds] = useState<number[]>([])
  const [completedRackIds, setCompletedRackIds] = useState<number[]>([])
  const [failedRacks, setFailedRacks] = useState<Array<{ rack: any; message: any }>>([])
  const [rackPanelBusy, setRackPanelBusy] = useState(false)
  const [faultModalOpen, setFaultModalOpen] = useState(false)
  const [cabinetVentilated, setCabinetVentilated] = useState(false)
  const [lightCommandBusy, setLightCommandBusy] = useState(false)
  const [lightFeedback, setLightFeedback] = useState<{ severity: 'success' | 'info' | 'warning' | 'error'; message: any } | null>(null)
  const resetSimulationOperation = useCallback(() => {
    setOperation(null)
    setOperationBusy(false)
    setOperationPhase('confirm')
    setOperationError('')
    setSentRackIds([])
    setCompletedRackIds([])
    setFailedRacks([])
    setCabinetVentilated(false)
  }, [])
  const canOperate = permissions.includes('cabinet.control')
  const recoveryStarted = useCallback((action: 'RESUME' | 'HOME', baselineId: number) => {
    if (action === 'HOME') resetSimulationOperation()
    else {
      setBaselineOperationId(baselineId)
      setFailedRacks([])
      setOperationError('')
      setOperationPhase('waiting')
    }
    setLightFeedback(null)
  }, [resetSimulationOperation])
  const query = useQuery({ queryKey: ['cabinet', id, 'racks'], queryFn: async () => (await cabinetAPI.getRacks(Number(id))).data, refetchInterval: 2000 })
  const racks: any[] = Array.isArray(query.data) ? query.data : []
  const loading = query.isLoading || cabinetStatus.isLoading
  const health = useQuery({
    queryKey: ['cabinet-operation-health'],
    queryFn: async () => (await api.get('/system/health')).data,
    refetchInterval: 1000,
  })
  const simulationState = (health.data?.simulation_states || []).find((state: any) =>
    state.cabinet_index === Number(cabinet?.cabinet_index || Math.floor((Number(racks[0]?.rack_code) - 1) / 6) + 1))

  useEffect(() => {
    if (operation?.kind !== 'VENTILATE' || !['sending', 'waiting', 'uncertain'].includes(operationPhase) ||
        !sentRackIds.length || health.isError || !simulationState?.online) return
    // The authoritative snapshot survives lost/evicted OPRSTT start frames.
    // Match our command and every physical endpoint before confirming success.
    const commandId = `${operation.requestKey}-${operation.racks[0]?.id}`
    if (simulationState.last_command_id !== commandId || simulationState.system_state !== 'VENTILATED' ||
        simulationState.active_command_id || simulationState.pending_commands?.length || simulationState.fault_context ||
        simulationState.sensors?.position_trusted !== true || Object.values(simulationState.sensors?.faults || {}).some((faults: any) => faults?.length)) return
    const endpoints = operation.racks.every((rack, index) => {
      const physical = simulationState.racks?.[String(rack.rack_code)]
      const target = (Number(rack.rack_code) - (simulationState.cabinet_index - 1) * 6 - 1) * 120
      return physical && !physical.is_moving && Number.isFinite(target) && index < 6 &&
        Math.abs(physical.position_mm - target) < 1e-6 && Math.abs(physical.target_position_mm - target) < 1e-6
    })
    if (!endpoints || operation.racks.length !== 6) return
    setCompletedRackIds(operation.racks.map(rack => Number(rack.id)))
    setFailedRacks([])
    setOperationError('')
    setCabinetVentilated(true)
    setOperationPhase('success')
    void queryClient.invalidateQueries({ queryKey: ['cabinet', id, 'racks'] })
  }, [operation, operationPhase, sentRackIds, health.isError, simulationState, queryClient, id])

  const operationTelemetry = useQuery({
    queryKey: ['cabinet-operation-telemetry', operation?.requestKey],
    queryFn: async () => (await systemAPI.getOperationData(100)).data.data,
    enabled: !!operation && ['sending', 'waiting'].includes(operationPhase) && ['OPEN', 'CLOSE', 'VENTILATE'].includes(operation.kind),
    refetchInterval: 500,
    staleTime: 0
  })

  useEffect(() => {
    if (!operation || !['sending', 'waiting'].includes(operationPhase) || !operationTelemetry.data) return
    if (operation.kind === 'VENTILATE' && health.data?.device_type === 'IPCSIM') return
    const trackedRacks = operation.racks.filter((rack) => sentRackIds.includes(Number(rack.id)))
    if (!trackedRacks.length) return

    const failedEntry = operationTelemetry.data
      .filter((entry: any) => Number(entry.id) > baselineOperationId && Number(entry.state) === -2 && Number(entry.is_endpoint) === 1)
      .sort((a: any, b: any) => Number(b.id ?? 0) - Number(a.id ?? 0))[0]
    if (failedEntry) {
      const failedRack = operation.racks.find(rack => Number(rack.id) === Number(failedEntry.rack_id))
      if (failedRack) setFailedRacks(previous => previous.some(item => Number(item.rack.id) === Number(failedRack.id))
        ? previous
        : [...previous, { rack: failedRack, message: 'Simulation reported a movement fault.' }])
      setOperationPhase('uncertain')
      return
    }

    const completed = trackedRacks.filter((rack) => {
      const rackId = Number(rack.id)
      // Keep confirmations when earlier racks leave the rolling telemetry window.
      if (completedRackIds.includes(rackId)) return true
      const rackEntries = operationTelemetry.data
        .filter((entry: any) => Number(entry.rack_id) === rackId && Number(entry.id) > baselineOperationId)
        .sort((a: any, b: any) => Number(a.id ?? 0) - Number(b.id ?? 0))
      const movingState = operation.kind === 'OPEN' ? 1 : operation.kind === 'CLOSE' ? 2 : 3
      const movementEntry = rackEntries.find((entry: any) => Number(entry.state) === movingState && Number(entry.is_endpoint) !== 1)
      if (!movementEntry) return false
      const finalEntry = rackEntries
        .filter((entry: any) => Number(entry.id) > Number(movementEntry.id) && Number(entry.is_endpoint) === 1 && Number(entry.state) === -1)
        .at(-1)
      if (!finalEntry) return false

      const displacement = Number(finalEntry.displacement)
      return operation.kind === 'OPEN' ? displacement >= 64 : displacement <= 0
    })
    const completedIds = completed.map((rack) => Number(rack.id))
    if (completedIds.length !== completedRackIds.length) setCompletedRackIds(completedIds)
    if (completedIds.length !== trackedRacks.length) return
    if (sentRackIds.length + failedRacks.length < operation.racks.length) return

    setOperationPhase(failedRacks.length ? 'uncertain' : 'success')
    void queryClient.invalidateQueries({ queryKey: ['cabinet', id, 'racks'] })
  }, [baselineOperationId, completedRackIds, failedRacks, id, operation, operationPhase, operationTelemetry.data, queryClient, sentRackIds, health.data?.device_type])

  useEffect(() => {
    if (operationPhase !== 'waiting' || faultModalOpen) return
    const timeout = window.setTimeout(() => setOperationPhase('uncertain'), 60000)
    return () => window.clearTimeout(timeout)
  }, [operationPhase, faultModalOpen])

  const closeOperationDialog = () => {
    if (operationBusy || operationPhase === 'sending' || operationPhase === 'waiting') return
    setOperation(null)
    setOperationPhase('confirm')
    setBaselineOperationId(0)
    setOperationError('')
    setSentRackIds([])
    setCompletedRackIds([])
    setFailedRacks([])
  }

  const confirmOperation = async () => {
    if (!operation || !id || !cabinetActiveRef.current || !canOperate || dispatchingRef.current) return
    dispatchingRef.current = true
    setOperationBusy(true)
    setOperationPhase('sending')
    setOperationError('')
    setSentRackIds([])
    setCompletedRackIds([])
    setFailedRacks([])
    try {
      const telemetry = await systemAPI.getOperationData(100)
      setBaselineOperationId(Math.max(0, ...(telemetry.data.data || []).map((entry: any) => Number(entry.id) || 0)))

      const sentIds: number[] = []
      const failures: Array<{ rack: any; message: any }> = []
      // VENTILATE moves the entire six-rack group. One request owns the motion;
      // sending another per-rack request would conflict with that active command.
      const dispatchRacks = operation.kind === 'VENTILATE' ? operation.racks.slice(0, 1) : operation.racks
      for (const rack of dispatchRacks) {
        if (!cabinetActiveRef.current) {
          failures.push({ rack, message: 'Cabinet inactive. Controls are unavailable.' })
          setFailedRacks([...failures])
          break
        }
        try {
          const response = await api.post('/operator/device-commands', {
            rack_id: Number(rack.id),
            kind: operation.kind,
            request_key: `${operation.requestKey}-${rack.id}`
          }, { headers: { 'X-Operator-Session': session } })
          if (response.data.state === 'local_sent') sentIds.push(...(operation.kind === 'VENTILATE' ? operation.racks : [rack]).map(item => Number(item.id)))
          else failures.push({ rack, message: 'Command delivery is uncertain.' })
        } catch (error: any) {
          if (error?.response?.status === 403) onSessionExpired()
          failures.push({ rack, message: error || 'Command failed.' })
        }
        setSentRackIds([...sentIds])
        setFailedRacks([...failures])
      }

      if (!sentIds.length) {
        setOperationPhase('uncertain')
      } else if (operation.kind === 'OPEN' || operation.kind === 'CLOSE' || operation.kind === 'VENTILATE') {
        setOperationPhase('waiting')
      } else {
        setOperationPhase(failures.length ? 'uncertain' : 'sent')
      }
    } catch (error: any) {
      if (error?.response?.status === 403) onSessionExpired()
      setOperationError(error || 'The operation could not be completed.')
      setOperationPhase('confirm')
    } finally {
      dispatchingRef.current = false
      setOperationBusy(false)
    }
  }

  const operationLabel = operation?.kind === 'VENTILATE'
    ? uiText('ventilate all {0} racks in this cabinet', operation.racks.length)
    : `${statusText(operation?.kind)} ${operation?.racks[0]?.rack_name || operation?.racks[0]?.rack_code || uiText('this rack')}`
  const requestOperation = (kind: CabinetOperation['kind'], targetRacks: any[]) => {
    if (!cabinetActiveRef.current || !canOperate) return
    const requestKey = Array.from(crypto.getRandomValues(new Uint8Array(24)), value => value.toString(16).padStart(2, '0')).join('')
    setOperation({ kind, racks: targetRacks, requestKey })
    setOperationPhase('confirm')
    setBaselineOperationId(0)
    setOperationError('')
    setSentRackIds([])
    setCompletedRackIds([])
    setFailedRacks([])
  }

  const sendLightCommand = async (rack: any, kind: 'LIGHT' | 'LIGHT_OFF') => {
    if (!cabinetActiveRef.current || !canOperate || operation || rackPanelBusy || lightCommandBusy) return
    setLightCommandBusy(true)
    try {
      const requestKey = Array.from(crypto.getRandomValues(new Uint8Array(24)), value => value.toString(16).padStart(2, '0')).join('')
      const response = await api.post('/operator/device-commands', {
        rack_id: Number(rack.id),
        kind,
        request_key: requestKey
      }, { headers: { 'X-Operator-Session': session } })
      setLightFeedback(response.data.state === 'local_sent'
        ? { severity: 'info', message: 'Light command sent. Waiting for Simulation snapshot' }
        : { severity: 'warning', message: 'Light command delivery is uncertain. Check the rack before retrying.' })
    } catch (error: any) {
      if (error?.response?.status === 403) onSessionExpired()
      setLightFeedback({ severity: 'error', message: error || 'Light command failed.' })
    } finally {
      setLightCommandBusy(false)
    }
  }

  const dialogTitle = operationPhase === 'success'
    ? operation?.kind === 'VENTILATE'
      ? 'Cabinet ventilation complete'
      : `${operation?.kind === 'OPEN' ? 'Rack opened' : 'Rack closed'} successfully`
    : operationPhase === 'waiting'
      ? operation?.kind === 'VENTILATE'
        ? 'Ventilating cabinet'
        : `${operation?.kind === 'OPEN' ? 'Opening' : 'Closing'} rack`
      : operationPhase === 'sending'
        ? 'Sending command'
        : operationPhase === 'uncertain'
          ? 'Operation not confirmed'
          : operationPhase === 'sent'
            ? 'Operation sent'
            : 'Confirm operation'
  const ventilationMovingEvent = operation?.kind === 'VENTILATE'
    ? operationTelemetry.data?.filter((entry: any) => Number(entry.id) > baselineOperationId && Number(entry.movement_speed) > 0 &&
      Number(entry.is_endpoint) !== 1 && [1, 2].includes(Number(entry.state)))
      .sort((a: any, b: any) => Number(b.id) - Number(a.id))[0]
    : undefined
  const ventilationMovingRack = ventilationMovingEvent && racks.find(rack => Number(rack.id) === Number(ventilationMovingEvent.rack_id))

  return <Stack className="cabinet-detail" spacing={1.25}>
    <Box className="cabinet-detail-heading" sx={{ pb: 0.5 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={1.25}>
        <Stack direction="row" alignItems="center" spacing={1} minWidth={0}>
          {!cabinetId && <Button size="small" startIcon={<ArrowBack />} onClick={() => navigate('/cabinets')} sx={{ px: 1.5, flexShrink: 0, border: '1px solid', borderColor: 'divider', bgcolor: 'background.paper', borderRadius: 2.5 }}>{uiText("Tủ & rack")}</Button>}
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
              <Typography variant="h4" sx={{ fontWeight: 750, lineHeight: 1.2, letterSpacing: '-0.035em', fontSize: { xs: 24, md: 26 } }}>{localeTemplate("Cabinet {0}", racks[0]?.cabinet_index ?? racks[0]?.cabinet_code ?? id)}</Typography>
              {!loading && !!cabinet && health.data?.device_type === 'IPC' && <Chip size="small" label={statusText(health.isError ? 'Unknown' : health.data?.hardware_status === 'FAULT' ? 'Fault' : health.data?.serial_connected ? 'Connected' : 'Offline')} variant="outlined" />}
              {!canOperate && <Chip size="small" label={uiText("Operator access required")} color="warning" variant="outlined" />}
            </Stack>

          </Box>
        </Stack>
      </Stack>
    </Box>
    {query.isError && <Alert severity="error">{uiText("Could not load cabinet racks. Check the local IPC connection and retry.")}</Alert>}
    {loading && <Skeleton variant="rounded" height={360} />}
    {!loading && !query.isError && !cabinetStatus.isError && !cabinet && <Alert severity="warning">{uiText('Cabinet not found')}</Alert>}
    {!loading && !query.isError && cabinet && !racks.length && <Alert severity="warning">{uiText("No racks are configured for this cabinet.")}</Alert>}
    {!loading && cabinet && !cabinetActive && <Alert severity="warning">{uiText('Cabinet inactive. Controls are unavailable.')}</Alert>}
    {!!cabinet && !!racks.length && <Box component="fieldset" disabled={!cabinetActive} sx={{ border: 0, p: 0, m: 0, minWidth: 0, opacity: cabinetActive ? 1 : 0.45 }}>
    <RackOperationPanel utilities={health.data?.device_type === 'IPC' ? undefined : utilitiesDisabled => <Button
          variant="outlined"
          size="small"
          startIcon={<Air />}
          disabled={utilitiesDisabled || !cabinetActive || !canOperate || operationBusy || !!operation || rackPanelBusy || cabinetVentilated || !racks.length}
          onClick={() => requestOperation('VENTILATE', racks)}
          title={uiText("Thông gió toàn bộ tủ")}
          sx={{ px: 2, borderRadius: 2.5, boxShadow: 'none', alignSelf: { xs: 'stretch', sm: 'center' }, flexShrink: 0 }}
        > {uiText("Ventilate cabinet")} </Button>} cabinetActive={cabinetActive} cabinetId={id} racks={racks} session={session} permissions={permissions} onSessionExpired={onSessionExpired} onLightRequest={sendLightCommand} lightBusy={lightCommandBusy} ventilation={operation?.kind === 'VENTILATE' ? { phase: operationPhase, baselineId: baselineOperationId, sentRackIds, completedRackIds } : null} externalVentilated={operation?.kind === 'VENTILATE' && operationPhase === 'success'} onBusyChange={setRackPanelBusy} onSimulationRestart={resetSimulationOperation} onFaultVisibilityChange={setFaultModalOpen} onRecoveryStarted={recoveryStarted} externalError={operationPhase === 'uncertain' ? operationError || failedRacks[0]?.message || 'Operation could not be confirmed.' : lightFeedback?.severity === 'error' ? lightFeedback.message : undefined} onVentilatedChange={setCabinetVentilated} externalGapInvalidation={operation?.kind === 'VENTILATE' && ['success', 'uncertain'].includes(operationPhase) ? operation.requestKey : ''} blocked={!!operation} />
    </Box>}
    <Snackbar open={!!lightFeedback} autoHideDuration={3500} onClose={() => setLightFeedback(null)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
      {lightFeedback ? <Alert severity={lightFeedback.severity} variant="filled" onClose={() => setLightFeedback(null)}>{lightFeedback.severity === 'success' ? uiText(lightFeedback.message) : errorText(lightFeedback.message)}</Alert> : <span />}
    </Snackbar>
    <Dialog className="cabinet-operation-dialog" open={!!operation && !faultModalOpen} onClose={closeOperationDialog} maxWidth="sm" fullWidth disableEscapeKeyDown={operationPhase === 'sending' || operationPhase === 'waiting'} PaperProps={{ sx: { borderRadius: 4, overflow: 'hidden' } }}>
      <Box sx={{ height: 5, bgcolor: operationPhase === 'success' ? 'success.main' : operationPhase === 'uncertain' ? 'warning.main' : 'info.main' }} />
      <DialogTitle sx={{ pb: 1, fontWeight: 750 }}>{uiText(dialogTitle)}</DialogTitle>
      <DialogContent sx={{ pt: 1.5 }}>
        {operationPhase === 'success' ? (
          <Stack alignItems="center" spacing={1.25} sx={{ py: 2, textAlign: 'center' }}>
            <Avatar sx={{ width: 64, height: 64, bgcolor: theme => alpha(theme.palette.success.main, 0.08), color: 'success.main' }}><CheckCircle sx={{ fontSize: 42 }} /></Avatar>
            <Typography variant="h6" fontWeight={750}>{operation?.kind === 'VENTILATE' ? uiText('Cabinet ventilation complete') : uiText("{0} successfully", operation?.kind === 'OPEN' ? uiText('Rack opened') : uiText('Rack closed'))}</Typography>
            <Typography color="text.secondary">
              {operation?.kind === 'VENTILATE' ? uiText("All {0} racks returned to the ventilation endpoint.", sentRackIds.length) : uiText('Simulation telemetry confirmed the rack reached its target endpoint.')}
            </Typography>
          </Stack>
        ) : operationPhase === 'waiting' || operationPhase === 'sending' ? (
          <Stack spacing={1.5} sx={{ py: 1 }}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              <CircularProgress size={26} />
              <Box>
                <Typography fontWeight={700}>{operationPhase === 'sending' ? uiText('Sending local commands') : uiText('Waiting for simulation')}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {operation?.kind === 'VENTILATE' ? ventilationMovingRack ? uiText("Moving Rack {0} {1} · {2}%", racks.findIndex(rack => rack.id === ventilationMovingRack.id) + 1, Number(ventilationMovingEvent?.state) === 1 ? uiText('LEFT') : uiText('RIGHT'), Math.min(100, Math.round(Number(ventilationMovingEvent?.displacement || 0) / 64 * 100))) : operationPhase === 'sending' ? uiText('Dispatching ventilation commands…') : uiText('Waiting for the six rack endpoints.') : operationPhase === 'sending' ? uiText('Contacting each rack through the local Serial link.') : uiText('Completion is confirmed by fresh endpoint telemetry.')}
                </Typography>
              </Box>
            </Stack>
            {operationPhase === 'waiting' && <LinearProgress variant="determinate" value={operation?.kind === 'VENTILATE' ? completedRackIds.length / Math.max(1, operation.racks.length) * 100 : sentRackIds.length ? completedRackIds.length / sentRackIds.length * 100 : 0} sx={{ height: 7, borderRadius: 4 }} />}
            {operation?.kind === 'VENTILATE' && <Alert severity="info" icon={<Air />}>{uiText("Ventilation target: six racks evenly spaced with five 20 mm gaps. The access aisle is unavailable during this cycle.")} {displayNumber(completedRackIds.length)}{uiText("/6 complete.")}</Alert>}
            <Stack spacing={0.75}>
              {operation?.racks.map((rack: any) => {
                const rackId = Number(rack.id)
                const complete = completedRackIds.includes(rackId)
                const failed = failedRacks.some(item => Number(item.rack.id) === rackId)
                const sent = sentRackIds.includes(rackId)
                const isMoving = operation.kind === 'VENTILATE' && Number(ventilationMovingEvent?.rack_id) === rackId
                return <Stack key={rackId} direction="row" alignItems="center" spacing={1} sx={{ py: 0.75, px: 1, borderRadius: 1, bgcolor: 'background.default' }}>
                  {complete ? <CheckCircle color="success" fontSize="small" /> : failed ? <ErrorOutline color="error" fontSize="small" /> : <CircularProgress size={16} />}
                  <Typography variant="body2" sx={{ flex: 1 }}>{(rack.rack_name || localeTemplate("Rack {0}", rack.rack_code))}</Typography>
                  <Chip size="small" label={complete ? uiText('Complete') : failed ? uiText('Not confirmed') : isMoving ? uiText("Moving {0}", Number(ventilationMovingEvent?.state) === 1 ? uiText('LEFT') : uiText('RIGHT')) : sent ? operation.kind === 'VENTILATE' ? uiText('Ventilating') : uiText('Running') : uiText('Queued')} color={complete ? 'success' : failed ? 'error' : isMoving ? 'warning' : 'default'} variant={complete || failed ? 'filled' : 'outlined'} />
                </Stack>
              })}
            </Stack>
            {operationTelemetry.isError && <Alert severity="warning">{uiText("Local telemetry is temporarily unavailable; the popup will keep waiting.")}</Alert>}
          </Stack>
        ) : operationPhase === 'uncertain' ? (
          <Stack spacing={1.25}>
            <Alert severity="warning" icon={<ErrorOutline />}>{uiText("Some commands could not be confirmed, or a rack did not reach its endpoint within 60 seconds. Check the cabinet before retrying.")}</Alert>
            {failedRacks.map(({ rack, message }) => <Typography key={rack.id} variant="body2" color="error">{(rack.rack_name || localeTemplate("Rack {0}", rack.rack_code))}: {errorText(message)}</Typography>)}
          </Stack>
        ) : operationPhase === 'sent' ? (
          <Alert severity="info">{uiText("The")} {uiText(operation?.kind)} {uiText("command was sent through the local Serial link.")}</Alert>
        ) : (
          <Stack spacing={1.5}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              <Avatar variant="rounded" sx={{ bgcolor: theme => alpha(operation?.kind === 'VENTILATE' ? theme.palette.info.main : theme.palette.primary.main, 0.08), color: operation?.kind === 'VENTILATE' ? 'info.main' : 'primary.main', borderRadius: 3 }}>
                {operation?.kind === 'VENTILATE' ? <Air /> : operation?.kind === 'OPEN' ? <LockOpen /> : operation?.kind === 'CLOSE' ? <Lock /> : <Lightbulb />}
              </Avatar>
              <Box>
                <Typography fontWeight={700}>{uiText(operationLabel)}</Typography>
                <Typography variant="body2" color="text.secondary">{uiText("Commands run locally; no Server confirmation is required.")}</Typography>
              </Box>
            </Stack>
            <Divider />
            {operation?.kind === 'VENTILATE' && <Typography variant="body2" color="text.secondary">{uiText("The command will be sent to every rack in this cabinet (")}{displayNumber(operation.racks.length)}).</Typography>}
            {operationError && <Alert severity="error">{errorText(operationError)}</Alert>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        {operationPhase === 'success' || operationPhase === 'sent' || operationPhase === 'uncertain' ? (
          <Button onClick={closeOperationDialog} variant="contained" sx={{ px: 2 }}>{uiText("Done")}</Button>
        ) : (
          <>
            {operationPhase === 'confirm' && <Button onClick={closeOperationDialog} disabled={operationBusy}>{uiText("Cancel")}</Button>}
            <Button onClick={() => void confirmOperation()} variant="contained" disabled={!cabinetActive || operationBusy || operationPhase !== 'confirm'} sx={{ px: 2 }}>
              {operationBusy ? <CircularProgress size={20} color="inherit" /> : operation?.kind === 'VENTILATE' ? uiText('Ventilate cabinet') : uiText('Confirm command')}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  </Stack>
}
