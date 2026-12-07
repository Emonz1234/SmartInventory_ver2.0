import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Step, StepLabel, Stepper, Table, TableBody, TableCell, TableRow, Typography } from '@mui/material'
import { CheckCircle } from '@mui/icons-material'
import { errorText, formatNumber, getLanguage, useLanguage } from '../i18n'
import api from '@api/client'

const pad = (value: any) => value == null ? '—' : String(value).padStart(2, '0')
const position = (value: any) => value != null && Number.isFinite(Number(value)) ? formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'

// A Server goods movement held by the IPC: nothing reaches the Simulation until the operator confirms.
// After confirmation the dialog follows the Simulation run and closes once it has finished.
export function CommandApprovalDialog({ session, permissions, onSessionExpired }: {
  session: string; permissions: string[]; onSessionExpired: () => void
}) {
  useLanguage()
  const copy = (vi: string, en: string) => getLanguage() === 'en' ? en : vi
  const headers = { 'X-Operator-Session': session }
  const approvals = useQuery({ queryKey: ['command-approvals', session], enabled: !!session && permissions.includes('inventory.view'),
    queryFn: async () => (await api.get('/operator/command-approvals', { headers })).data, refetchInterval: 1000, retry: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<any>('')
  const [dismissed, setDismissed] = useState<string[]>([])
  // The confirmed command stays on screen from the click until the Simulation reports its end,
  // even while the next poll has not caught up yet.
  const [tracked, setTracked] = useState<any>(null)
  const listed: any[] = approvals.data || []
  const live = tracked && listed.find((row: any) => row.id === tracked.id)
  const rows: any[] = listed.filter((row: any) => !dismissed.includes(row.id) && row.id !== tracked?.id)
  // A command already running on the Simulation takes precedence over the next one waiting.
  const current: any = tracked && !dismissed.includes(tracked.id)
    ? (live?.state === 'approved' ? live : tracked)
    : rows.find(row => row.state === 'approved') || rows[0]
  const canMove = permissions.includes('inventory.move')
  const approved = current?.state === 'approved'
  const execution = current?.execution
  const failed = approved && ['fault', 'paused', 'failed'].includes(execution)
  const [untracked, setUntracked] = useState(false)
  const lost = approved && !current.finished && (untracked || (current.simulation && !current.simulation.online))
  useEffect(() => {
    setUntracked(false)
    if (!tracked || live || busy) return
    const timer = window.setTimeout(() => setUntracked(true), 15000)
    return () => window.clearTimeout(timer)
  }, [tracked?.id, !!live, busy])

  useEffect(() => { if ((approvals.error as any)?.response?.status === 403) onSessionExpired() }, [approvals.error, onSessionExpired])
  useEffect(() => { setError('') }, [current?.id])
  useEffect(() => { if (live?.state === 'approved') setTracked(live) }, [live])
  const finish = (id: string) => {
    setDismissed(previous => [...previous, id])
    setTracked((previous: any) => previous?.id === id ? null : previous)
  }
  useEffect(() => {
    if (!approved || execution !== 'completed') return
    const timer = window.setTimeout(() => finish(current.id), 2500)
    return () => window.clearTimeout(timer)
  }, [approved, execution, current?.id])

  const decide = async (approve: boolean) => {
    setBusy(true)
    setError('')
    if (approve) setTracked({ ...current, state: 'approved', execution: 'sending', finished: false })
    try {
      await api.post(`/operator/command-approvals/${current.id}`, { approve }, { headers })
    } catch (failure: any) {
      if (failure?.response?.status === 403) onSessionExpired()
      setTracked(null)
      setError(failure)
    } finally {
      setBusy(false)
      await approvals.refetch()
    }
  }

  const kind = current?.kind === 'PUT' ? copy('Nhập hàng', 'Stock in') : current?.kind === 'PICK' ? copy('Xuất hàng', 'Stock out') : copy('Điều chỉnh tồn', 'Adjustment')
  const details: [string, any][] = current ? [
    [copy('Thao tác', 'Operation'), kind],
    [copy('Sản phẩm', 'Product'), [current.item_code, current.item_name].filter(Boolean).join(' – ') || '—'],
    [copy('Số lượng', 'Quantity'), `${formatNumber(current.quantity)} ${current.unit || ''}`.trim()],
    [copy('Vị trí', 'Location'), `Cabinet ${pad(current.cabinet_index)}${current.cabinet_name ? ` (${current.cabinet_name})` : ''} / Rack ${pad(current.rack_index)}${current.bin_code ? ` / ${current.bin_code}` : ''}`],
    [copy('Người yêu cầu', 'Requested by'), current.requested_by || '—'],
  ] : []
  const steps = [copy('Xác nhận', 'Confirm'), copy('Gửi xuống Simulation', 'Send to Simulation'), copy('Simulation thực hiện', 'Simulation running'), copy('Hoàn tất', 'Complete')]
  const activeStep = !approved ? 0 : execution === 'sending' ? 1 : execution === 'completed' ? 4 : 2
  const simulation = current?.simulation || {}
  const progress = execution === 'sending'
    ? copy('Đang gửi lệnh xuống Simulation…', 'Sending the command to the Simulation…')
    : execution === 'moving' || simulation.is_moving
      ? `${copy('Rack đang di chuyển', 'Rack moving')}: ${position(simulation.position_mm)} / ${position(simulation.target_position_mm)} mm`
      : copy('Simulation đã nhận lệnh, đang chờ thực hiện…', 'The Simulation received the command and is about to run it…')

  return <Dialog open={!!current} maxWidth="sm" fullWidth disableEscapeKeyDown>
    <DialogTitle fontWeight={750}>{approved ? copy('Simulation đang thực hiện lệnh', 'Simulation running the command') : copy('Xác nhận gửi lệnh xuống Simulation', 'Confirm sending command to Simulation')}</DialogTitle>
    <DialogContent><Stack spacing={1.5}>
      <Stepper activeStep={activeStep} alternativeLabel>
        {steps.map((label, index) => <Step key={label}><StepLabel error={failed && index === activeStep}>{label}</StepLabel></Step>)}
      </Stepper>
      {!approved && <Typography color="text.secondary">{copy('Server đã gửi lệnh thao tác hàng hóa. Lệnh chưa được gửi xuống Simulation cho đến khi bạn xác nhận.',
        'The Server sent a goods movement. It is not sent to the Simulation until you confirm.')}</Typography>}
      <Table size="small"><TableBody>{details.map(([label, value]) => <TableRow key={label}>
        <TableCell sx={{ fontWeight: 650, width: 150 }}>{label}</TableCell><TableCell>{value}</TableCell>
      </TableRow>)}</TableBody></Table>
      {approved && (execution === 'completed'
        ? <Stack direction="row" alignItems="center" spacing={1}><CheckCircle color="success" /><Typography>{copy('Simulation đã hoàn tất thao tác. Tiếp tục kiểm đếm và xác nhận trên Server.', 'The Simulation finished. Count the goods and confirm on the Server.')}</Typography></Stack>
        : failed
          ? <Alert severity="error">{copy('Simulation không hoàn tất lệnh', 'The Simulation did not complete the command')}{current.error ? `: ${errorText(current.error)}` : '.'}</Alert>
          : <Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={22} /><Typography>{progress}</Typography></Stack>)}
      {approved && simulation.system_state && <Typography variant="body2" color="text.secondary">
        {copy('Trạng thái Simulation', 'Simulation state')}: {simulation.system_state}
      </Typography>}
      {lost && <Alert severity="warning">{untracked
        ? copy('IPC không còn báo tiến trình của lệnh này. Kiểm tra kết quả tại trang Giao dịch.', 'The IPC no longer reports progress for this command. Check the outcome on the Transactions page.')
        : copy('Mất kết nối với Simulation; đang chờ kết nối lại để xác định kết quả.', 'Simulation connection lost; waiting to reconnect to determine the outcome.')}</Alert>}
      {!approved && !canMove && <Alert severity="warning">{copy('Tài khoản hiện tại không có quyền thao tác hàng hóa.', 'The current account cannot move goods.')}</Alert>}
      {error && <Alert severity="error">{errorText(error)}</Alert>}
    </Stack></DialogContent>
    <DialogActions>
      {!approved ? <>
        <Button color="inherit" disabled={busy || !canMove} onClick={() => void decide(false)}>{copy('Hủy', 'Cancel')}</Button>
        <Button variant="contained" disabled={busy || !canMove} onClick={() => void decide(true)}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>{copy('Xác nhận', 'Confirm')}</Button>
      </> : failed || lost
        ? <Button onClick={() => finish(current.id)}>{copy('Đóng', 'Close')}</Button>
        : <Button variant="contained" disabled startIcon={execution === 'completed' ? <CheckCircle /> : <CircularProgress size={16} color="inherit" />}>
            {execution === 'completed' ? copy('Hoàn tất', 'Complete') : copy('Đang xử lý…', 'Processing…')}
          </Button>}
    </DialogActions>
  </Dialog>
}
