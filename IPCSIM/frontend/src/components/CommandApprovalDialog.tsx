import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Checkbox, Stack, Step, StepLabel, Stepper, Table, TableBody, TableCell, TableRow, TextField, Typography } from '@mui/material'
import { CheckCircle } from '@mui/icons-material'
import { errorText, formatNumber, getLanguage, useLanguage } from '../i18n'
import api from '@api/client'

const pad = (value: any) => value == null ? '—' : String(value).padStart(2, '0')
const position = (value: any) => value != null && Number.isFinite(Number(value)) ? formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'

// A Server command held by the IPC: nothing reaches the device until the operator confirms.
// After confirmation the dialog follows the device run and closes once it has finished.
// A goods command stays until the operator reports the outcome, the Server records it,
// and the operator chooses to keep the rack open or close the cabinet.
export function CommandApprovalDialog({ session, permissions, onSessionExpired }: {
  session: string; permissions: string[]; onSessionExpired: () => void
}) {
  useLanguage()
  const copy = (vi: string, en: string) => getLanguage() === 'en' ? en : vi
  const headers = { 'X-Operator-Session': session }
  const approvals = useQuery({ queryKey: ['command-approvals', session], enabled: !!session && (permissions.includes('inventory.view') || permissions.includes('cabinet.control')),
    queryFn: async () => (await api.get('/operator/command-approvals', { headers })).data, refetchInterval: 1000, retry: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<any>('')
  // Holds the command id, so the check never carries over to the next command.
  const [areaChecked, setAreaChecked] = useState('')
  const [note, setNote] = useState('')
  const [dismissed, setDismissed] = useState<string[]>([])
  // The confirmed command stays on screen from the click until the device reports its end,
  // even while the next poll has not caught up yet.
  const [tracked, setTracked] = useState<any>(null)
  const listed: any[] = approvals.data || []
  const live = tracked && listed.find((row: any) => row.id === tracked.id)
  const canMove = permissions.includes('inventory.move')
  // The keep-open decision comes back even when the operator closed the dialog while the outcome was being sent.
  const rows: any[] = listed.filter((row: any) => (row.awaiting_decision ? canMove : !dismissed.includes(row.id)) && row.id !== tracked?.id)
  // A command already running on the device takes precedence over the next one waiting.
  const current: any = tracked && !dismissed.includes(tracked.id)
    ? (live?.state === 'approved' ? live : tracked)
    : rows.find(row => row.state === 'approved') || rows[0]
  // Manual OPEN/CLOSE commands carry no kind and no goods details.
  const goods = !!current?.kind
  const canDecide = canMove || (!goods && permissions.includes('cabinet.control'))
  const approved = current?.state === 'approved'
  const execution = current?.execution
  const failed = approved && ['fault', 'paused', 'failed'].includes(execution)
  // Goods moved: the Server still needs the operator's outcome.
  const entry = listed.find((row: any) => row.id === current?.id)
  const awaiting = approved && !!entry?.awaiting_confirmation
  const deciding = approved && canMove && !!entry?.awaiting_decision
  const confirmation = awaiting ? entry.confirmation : null
  const sending = confirmation?.state === 'sending'
  const [untracked, setUntracked] = useState(false)
  const lost = approved && !current.finished && (untracked || (current.device && !current.device.online))
  useEffect(() => {
    setUntracked(false)
    if (!tracked || live || busy) return
    const timer = window.setTimeout(() => setUntracked(true), 15000)
    return () => window.clearTimeout(timer)
  }, [tracked?.id, !!live, busy])

  useEffect(() => { if ((approvals.error as any)?.response?.status === 403) onSessionExpired() }, [approvals.error, onSessionExpired])
  useEffect(() => { setError(''); setNote('') }, [current?.id])
  useEffect(() => { if (live?.state === 'approved') setTracked(live) }, [live])
  const finish = (id: string) => {
    setDismissed(previous => [...previous, id])
    setTracked((previous: any) => previous?.id === id ? null : previous)
  }
  useEffect(() => {
    if (!approved || execution !== 'completed' || awaiting || deciding) return
    const timer = window.setTimeout(() => finish(current.id), 2500)
    return () => window.clearTimeout(timer)
  }, [approved, execution, awaiting, deciding, current?.id])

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

  const report = async (success: boolean) => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/operator/command-approvals/${current.id}/confirm`,
        { success, note: note.trim() || copy('Đã kiểm đếm tại IPC.', 'Counted at the IPC.') }, { headers })
    } catch (failure: any) {
      if (failure?.response?.status === 403) onSessionExpired()
      setError(failure)
    } finally {
      await approvals.refetch()
      setBusy(false)
    }
  }

  const leave = async (action: 'KEEP_OPEN' | 'CLOSE') => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/operator/command-approvals/${current.id}/finish`, { action }, { headers })
      await approvals.refetch()
      finish(current.id)
    } catch (failure: any) {
      if (failure?.response?.status === 403) onSessionExpired()
      setError(failure)
      await approvals.refetch()
    } finally {
      setBusy(false)
    }
  }

  const kind = current?.kind === 'PUT' ? copy('Nhập hàng', 'Stock in') : current?.kind === 'PICK' ? copy('Xuất hàng', 'Stock out')
    : goods ? copy('Điều chỉnh tồn', 'Adjustment') : current?.action === 'CLOSE' ? copy('Đóng giá', 'Close rack') : copy('Mở giá', 'Open rack')
  const details: [string, any][] = !current ? [] : !goods ? [
    [copy('Thao tác', 'Operation'), kind],
    [copy('Vị trí', 'Location'), `Rack ${pad(current.address)}`],
  ] : [
    [copy('Thao tác', 'Operation'), kind],
    [copy('Sản phẩm', 'Product'), [current.item_code, current.item_name].filter(Boolean).join(' – ') || '—'],
    [copy('Số lượng', 'Quantity'), `${formatNumber(current.quantity)} ${current.unit || ''}`.trim()],
    [copy('Vị trí', 'Location'), `Cabinet ${pad(current.cabinet_index)}${current.cabinet_name ? ` (${current.cabinet_name})` : ''} / Rack ${pad(current.rack_index)}${current.bin_code ? ` / ${current.bin_code}` : ''}`],
    [copy('Người yêu cầu', 'Requested by'), current.requested_by || '—'],
  ]
  const steps = [copy('Xác nhận', 'Confirm'), copy('Gửi xuống thiết bị', 'Send to device'), copy('Thiết bị thực hiện', 'Device running'), copy('Hoàn tất', 'Complete')]
  const activeStep = !approved ? 0 : execution === 'sending' ? 1 : execution === 'completed' ? 4 : 2
  const device = current?.device || {}
  const progress = execution === 'sending'
    ? copy('Đang gửi lệnh xuống thiết bị…', 'Sending the command to the device…')
    : execution === 'moving' || device.is_moving
      // The ESP32 reports states only, never a position.
      ? copy('Rack đang di chuyển', 'Rack moving') + (device.position_mm == null ? '…' : `: ${position(device.position_mm)} / ${position(device.target_position_mm)} mm`)
      : copy('Thiết bị đã nhận lệnh, đang chờ thực hiện…', 'The device received the command and is about to run it…')

  return <Dialog open={!!current} maxWidth="sm" fullWidth disableEscapeKeyDown>
    <DialogTitle fontWeight={750}>{deciding ? copy('Giữ tủ mở hay đóng tủ?', 'Keep the cabinet open or close it?') : awaiting ? copy('Xác nhận kết quả hàng hóa', 'Confirm the goods outcome') : approved ? copy('Thiết bị đang thực hiện lệnh', 'Device running the command') : copy('Xác nhận gửi lệnh xuống thiết bị', 'Confirm sending command to device')}</DialogTitle>
    <DialogContent><Stack spacing={1.5}>
      <Stepper activeStep={activeStep} alternativeLabel>
        {steps.map((label, index) => <Step key={label}><StepLabel error={failed && index === activeStep}>{label}</StepLabel></Step>)}
      </Stepper>
      {!approved && <Typography color="text.secondary">{copy('Server đã gửi lệnh. Lệnh chưa được gửi xuống thiết bị cho đến khi bạn xác nhận.',
        'The Server sent a command. It is not sent to the device until you confirm.')}</Typography>}
      <Table size="small"><TableBody>{details.map(([label, value]) => <TableRow key={label}>
        <TableCell sx={{ fontWeight: 650, width: 150 }}>{label}</TableCell><TableCell>{value}</TableCell>
      </TableRow>)}</TableBody></Table>
      {approved && (execution === 'completed'
        ? <Stack direction="row" alignItems="center" spacing={1}><CheckCircle color="success" /><Typography>{awaiting
            ? copy('Giá đã đến vị trí. Thực hiện nhập, xuất hàng, kiểm đếm rồi xác nhận kết quả.', 'The rack is in position. Move the goods, count them, then confirm the outcome.')
            : deciding
              ? entry.confirmation?.success === false
                ? copy('Đã ghi nhận kết quả không thành công, tồn kho không đổi.', 'The unsuccessful outcome is recorded; stock is unchanged.')
                : copy('Server đã ghi nhận kết quả hàng hóa.', 'The Server recorded the goods outcome.')
              : copy('Thiết bị đã hoàn tất thao tác.', 'The device finished.')}</Typography></Stack>
        : failed
          ? <Alert severity="error">{copy('Thiết bị không hoàn tất lệnh', 'The device did not complete the command')}{current.error ? `: ${errorText(current.error)}` : '.'}</Alert>
          : <Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={22} /><Typography>{progress}</Typography></Stack>)}
      {deciding && <Alert severity="warning">{copy('Tủ vẫn đang mở. Trước khi đóng, kiểm tra không có người hoặc vật cản trong vùng dịch chuyển.',
        'The cabinet is still open. Before closing, check that no people or obstacles are in the movement area.')}</Alert>}
      {awaiting && !sending && canDecide && <TextField size="small" multiline maxRows={3} value={note} disabled={busy}
        onChange={event => setNote(event.target.value)} inputProps={{ maxLength: 500 }}
        label={copy('Ghi chú (bắt buộc khi không thành công)', 'Note (required when unsuccessful)')} />}
      {awaiting && !canDecide && <Alert severity="warning">{copy('Tài khoản hiện tại không có quyền xác nhận hàng hóa.', 'The current account cannot confirm goods.')}</Alert>}
      {sending && <Alert severity="info">{copy('Đã lưu kết quả tại IPC, đang chờ Server ghi nhận. Khi mất kết nối, IPC tự gửi lại.',
        'The outcome is saved on the IPC and waits for the Server. It is resent automatically after a connection loss.')}</Alert>}
      {confirmation?.state === 'rejected' && <Alert severity="error">{copy('Server từ chối kết quả, tồn kho chưa thay đổi', 'The Server rejected the outcome; stock is unchanged')}: {errorText(confirmation.error)}</Alert>}
      {approved && device.system_state && <Typography variant="body2" color="text.secondary">
        {copy('Trạng thái thiết bị', 'Device state')}: {device.system_state}
      </Typography>}
      {lost && <Alert severity="warning">{untracked
        ? copy('IPC không còn báo tiến trình của lệnh này. Kiểm tra kết quả tại trang Giao dịch.', 'The IPC no longer reports progress for this command. Check the outcome on the Transactions page.')
        : copy('Mất kết nối với thiết bị; đang chờ kết nối lại để xác định kết quả.', 'Device connection lost; waiting to reconnect to determine the outcome.')}</Alert>}
      {!approved && canDecide && <FormControlLabel
        control={<Checkbox checked={areaChecked === current?.id} disabled={busy} onChange={event => setAreaChecked(event.target.checked ? current.id : '')} />}
        label={copy('Đã kiểm tra vùng dịch chuyển, không có người hoặc vật cản', 'I checked the movement area; no people or obstacles')} />}
      {!approved && !canDecide && <Alert severity="warning">{copy('Tài khoản hiện tại không có quyền phê duyệt lệnh.', 'The current account cannot approve commands.')}</Alert>}
      {error && <Alert severity="error">{errorText(error)}</Alert>}
    </Stack></DialogContent>
    <DialogActions>
      {!approved ? <>
        <Button color="inherit" disabled={busy || !canDecide} onClick={() => void decide(false)}>{copy('Hủy', 'Cancel')}</Button>
        <Button variant="contained" disabled={busy || !canDecide || areaChecked !== current?.id} onClick={() => void decide(true)}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>{copy('Xác nhận', 'Confirm')}</Button>
      </> : deciding ? <>
        <Button variant="outlined" disabled={busy} onClick={() => void leave('KEEP_OPEN')}>{copy('Giữ tủ mở', 'Keep open')}</Button>
        <Button variant="contained" disabled={busy} onClick={() => void leave('CLOSE')}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>{copy('Đóng tủ', 'Close cabinet')}</Button>
      </> : awaiting ? <>
        {(sending || !canDecide || confirmation) && <Button color="inherit" onClick={() => finish(current.id)}>{copy('Đóng', 'Close')}</Button>}
        {!sending && canDecide && <>
          <Button color="error" disabled={busy || !note.trim()} onClick={() => void report(false)}>{copy('Không thành công', 'Unsuccessful')}</Button>
          <Button variant="contained" disabled={busy} onClick={() => void report(true)}>{copy('Đã kiểm đếm, thành công', 'Counted, successful')}</Button>
        </>}
      </> : failed || lost
        ? <Button onClick={() => finish(current.id)}>{copy('Đóng', 'Close')}</Button>
        : <Button variant="contained" disabled startIcon={execution === 'completed' ? <CheckCircle /> : <CircularProgress size={16} color="inherit" />}>
            {execution === 'completed' ? copy('Hoàn tất', 'Complete') : copy('Đang xử lý…', 'Processing…')}
          </Button>}
    </DialogActions>
  </Dialog>
}
