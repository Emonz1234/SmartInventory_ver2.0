import { deviceFaultSummary } from '../DeviceFaultDetails'
import { t as uiText, errorText, useLanguage, LanguageSelector } from '../../i18n';
import { AppBar, Toolbar, Box, Typography, Chip, IconButton, Stack, Tooltip, Avatar } from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import api from '@api/client'
import { formatDateTime } from '@utils/date'
import { DeviceIdentity, deviceIcon } from '../../deviceIcon'
import { CloudSync, Circle, Logout, Menu } from '@mui/icons-material'

export const Header = ({ device, operatorName, operatorRoles, onLogout, onMenu }: { device: DeviceIdentity; operatorName: string; operatorRoles: string[]; onLogout: () => void; onMenu: () => void }) => {
  const language = useLanguage();
  const query = useQuery({ queryKey: ['header-health'], queryFn: async () => (await api.get('/system/health')).data, refetchInterval: 2000 })
  const status = query.isError ? {} : query.data || {}
  return <AppBar position="fixed" elevation={0} sx={{ bgcolor: 'background.paper', color: 'text.primary', borderBottom: '1px solid', borderColor: 'divider', boxShadow: '0 2px 12px rgba(23, 52, 58, 0.035)', zIndex: theme => theme.zIndex.drawer + 1 }}>
    <Toolbar sx={{ gap: { xs: 1, md: 1.5 }, minHeight: '64px !important', px: { xs: 1.5, md: 2.5 }, '& .language-trigger': { width: 40, height: 40, borderRadius: '10px', background: '#f5f8f9', borderColor: '#e6edef' } }}>
      <IconButton aria-label={uiText("Mở menu")} onClick={onMenu} sx={{ display: { md: 'none' } }}><Menu fontSize="small" /></IconButton>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ minWidth: 0, flexShrink: 1 }}>
        {device.device_id && <Box component="img" src={deviceIcon(device)} alt="" sx={{ width: 38, height: 38, flexShrink: 0, display: { xs: 'none', sm: 'block' } }} />}
        <Box sx={{ minWidth: 0 }}><Typography noWrap sx={{ fontWeight: 750, fontSize: { xs: 14, sm: 16 }, letterSpacing: '-0.3px', lineHeight: 1.3 }}>Smart Inventory</Typography><Typography noWrap variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: 13, mt: 0.25 }}>{(device.device_id || 'Edge')} · {device.device_type === 'IPC' ? uiText('Điều khiển thiết bị') : uiText('Mô phỏng vận hành')}</Typography></Box>
      </Stack><Box sx={{ flexGrow: 1 }} />
      <Stack direction="row" spacing={0.75} sx={{ display: { xs: 'none', lg: 'flex' }, alignItems: 'center', '& .MuiChip-root': { height: 28, borderRadius: '8px', fontSize: 13, bgcolor: '#f8fafb', borderColor: '#e4ecee' }, '& .MuiChip-colorSuccess': { bgcolor: '#edf8f3', borderColor: '#d5eee1' }, '& .MuiChip-colorWarning': { bgcolor: '#fff8ed', borderColor: '#f5e4c6' }, '& .MuiChip-colorError': { bgcolor: '#fff1ef', borderColor: '#f3d4ce' }, '& .MuiChip-icon': { fontSize: 16 } }}>
        <Tooltip title={status.hardware_status === 'FAULT' ? <Box sx={{ whiteSpace: 'pre-line' }}>{deviceFaultSummary(status, language)}</Box> : ''}><Chip size="small" icon={<Circle sx={{ fontSize: '10px !important' }} />} label={query.isError || query.isLoading ? uiText('Thiết bị: chưa xác định') : status.hardware_status === 'FAULT' ? uiText('Thiết bị: có lỗi') : status.serial_connected ? uiText('Thiết bị sẵn sàng') : uiText('Thiết bị mất kết nối')} color={status.hardware_status === 'FAULT' ? 'error' : status.serial_connected ? 'success' : 'default'} variant="outlined" /></Tooltip>
        <Tooltip title={uiText("Đồng bộ gần nhất: {0}{1}", status.last_successful_sync ? formatDateTime(status.last_successful_sync) : uiText('Chưa có'), status.sync_error ? ' · ' + errorText(status.sync_error) : '')}><Chip size="small" icon={<CloudSync />} label={query.isError || query.isLoading ? uiText("Máy chủ: chưa xác định") : status.server_online ? status.server_synced ? uiText('Đã đồng bộ') : uiText('Đang đồng bộ') : uiText('Server offline')} color={status.server_synced ? 'success' : 'warning'} variant="outlined" /></Tooltip>
        {status.pending_transactions > 0 && <Chip size="small" label={uiText("{0} giao dịch chờ", status.pending_transactions)} color="warning" />}
      </Stack>
      <LanguageSelector />
      <Stack direction="row" spacing={1} alignItems="center" sx={{ flexShrink: 0, px: { xs: 0.5, sm: 1 }, py: 0.5, border: '1px solid', borderColor: '#e6edef', bgcolor: '#f7fafb', borderRadius: 2.5 }}>
        <Avatar sx={{ width: 32, height: 32, border: '1px solid #d5e9e6', bgcolor: '#e7f3f2', color: 'primary.main', fontSize: 14, fontWeight: 700 }}>{operatorName.slice(0, 1).toUpperCase()}</Avatar>
        <Box sx={{ display: { xs: 'none', sm: 'block' }, maxWidth: { sm: 100, xl: 150 } }}><Typography variant="body2" noWrap fontWeight={700} sx={{ lineHeight: 1.3 }}>{operatorName}</Typography><Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block', fontSize: 13, lineHeight: 1.3, mt: 0.25 }}>{operatorRoles.join(' · ')}</Typography></Box>
        <Tooltip title={uiText("Đăng xuất")}><IconButton aria-label={uiText("Đăng xuất")} onClick={onLogout} size="small" sx={{ color: 'text.secondary', borderRadius: 2, '&:hover': { bgcolor: '#fff1ef', color: 'error.main' } }}><Logout fontSize="small" /></IconButton></Tooltip>
      </Stack>
    </Toolbar>
  </AppBar>
}
