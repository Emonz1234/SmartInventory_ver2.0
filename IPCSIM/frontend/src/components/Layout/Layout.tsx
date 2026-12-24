import { t as uiText, useLanguage } from '../../i18n';
import { useState } from 'react'
import { Box, Link, Typography } from '@mui/material'
import { Header } from './Header'
import { Sidebar } from './Sidebar'
import { DeviceIdentity } from '../../deviceIcon'
interface LayoutProps { device: DeviceIdentity; children: React.ReactNode; operatorName: string; onLogout: () => void; permissions: string[] }
export const Layout = ({ device, children, operatorName, onLogout, permissions }: LayoutProps) => {
  useLanguage();
  const [mobileOpen, setMobileOpen] = useState(false)
  return <Box sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
    <Header device={device} operatorName={operatorName} onLogout={onLogout} onMenu={() => setMobileOpen(true)} />
    <Sidebar mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} permissions={permissions} />
    <Box component="main" sx={{ flex: 1, minWidth: 0, mt: '64px', p: { xs: 1.5, sm: 2, xl: 2.5 } }}>
      <Box sx={{ maxWidth: 1600, mx: 'auto' }}>{children}</Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>Smart Inventory
        {(import.meta as any).env.VITE_SERVER_UI_URL && <Link sx={{ ml: 2 }} href={(import.meta as any).env.VITE_SERVER_UI_URL}>{uiText("Mở Control Center")}</Link>}
      </Typography>
    </Box>
  </Box>
}
