import { t as uiText, useLanguage } from '../../i18n';
import { Drawer, List, ListItemButton, ListItemIcon, ListItemText, Typography, Box, Stack, Chip } from '@mui/material'
import { NavLink } from 'react-router-dom'
import { localPageAllowed } from '../../roleAccess'
import { DashboardOutlined, Inventory2Outlined, StorageOutlined, CloudOutlined, SettingsOutlined, ReceiptLongOutlined, HistoryOutlined, ReportProblemOutlined } from '@mui/icons-material'
export const DRAWER_WIDTH = 240
const groups = [
  { title: 'VẬN HÀNH', items: [
    { label: 'Tổng quan', icon: DashboardOutlined, path: '/' },
    { label: 'Kho hàng', icon: Inventory2Outlined, path: '/inventory' },
    { label: 'Tủ & rack', icon: StorageOutlined, path: '/cabinets' }
  ] },
  { title: 'THEO DÕI & LỊCH SỬ', items: [
    { label: 'Giao dịch hàng hóa', icon: ReceiptLongOutlined, path: '/transactions' },
    { label: 'Hoạt động thiết bị', icon: HistoryOutlined, path: '/operation' },
    { label: 'Faults & maintenance', icon: ReportProblemOutlined, path: '/breakdown' },
    { label: 'Môi trường', icon: CloudOutlined, path: '/environment' }
  ] },
  { title: 'HỆ THỐNG', items: [{ label: 'Trạng thái hệ thống', icon: SettingsOutlined, path: '/system' }] }
]
export const Sidebar = ({ mobileOpen, onClose, permissions }: { mobileOpen: boolean; onClose: () => void; permissions: string[] }) => {
  useLanguage();
  const content = <Stack sx={{ height: '100%', px: 1.5, py: 2 }}>
    {groups.map(group => ({ ...group, items: group.items.filter(item => localPageAllowed(item.path, permissions)) })).filter(group => group.items.length).map((group, index) => <Box key={group.title} sx={{ mt: index === 0 ? 0 : 1.5 }}>
      <Typography sx={{ px: 1.5, mb: 1, fontSize: 12, fontWeight: 750, letterSpacing: 1.1, color: 'text.secondary' }}>{uiText(group.title)}</Typography>
      <List disablePadding>{group.items.map(item => <ListItemButton key={item.path} component={NavLink} to={item.path} end={item.path === '/'} onClick={onClose} sx={{ mb: 0.5, minHeight: 40, borderRadius: 2, px: 1.5, color: 'text.secondary', '&.active': { bgcolor: '#e5f3f1', color: 'primary.main', '& .MuiListItemText-primary': { fontWeight: 700 } }, '&:hover': { bgcolor: '#eff6f5' } }}>
        <ListItemIcon sx={{ color: 'inherit', minWidth: 34 }}><item.icon fontSize="small" /></ListItemIcon><ListItemText primary={uiText(item.label)} primaryTypographyProps={{ fontSize: 13 }} />
      </ListItemButton>)}</List>
    </Box>)}
    <Box sx={{ mt: 'auto', pt: 3, px: 1.5 }}><Chip size="small" label={uiText("Dữ liệu tại thiết bị")} variant="outlined" /><Typography variant="caption" display="block" color="text.secondary" sx={{ mt: 1 }}>{uiText("Danh mục được quản lý và đồng bộ từ máy chủ.")}</Typography></Box>
  </Stack>
  const paper = { width: DRAWER_WIDTH, boxSizing: 'border-box', borderRight: '1px solid', borderColor: 'divider', bgcolor: 'background.paper' }
  return <Box component="nav" aria-label={uiText("Điều hướng chính")} sx={{ width: { md: DRAWER_WIDTH }, flexShrink: 0 }}>
    <Drawer variant="temporary" open={mobileOpen} onClose={onClose} ModalProps={{ keepMounted: true }} sx={{ display: { xs: 'block', md: 'none' }, '& .MuiDrawer-paper': { ...paper, top: 64, height: 'calc(100% - 64px)' } }}>{content}</Drawer>
    <Drawer variant="permanent" sx={{ display: { xs: 'none', md: 'block' }, '& .MuiDrawer-paper': { ...paper, top: 64, height: 'calc(100% - 64px)' } }}>{content}</Drawer>
  </Box>
}
