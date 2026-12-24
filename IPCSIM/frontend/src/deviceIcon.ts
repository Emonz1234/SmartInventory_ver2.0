export type DeviceIdentity = { device_id?: string; device_type?: string }

const pins = 'M12 3v5M20 3v5M12 24v5M20 24v5M3 12h5M3 20h5M24 12h5M24 20h5'

/** One build serves every device, so the icon is drawn from the identity the API reports. */
export function deviceIcon({ device_id, device_type }: DeviceIdentity) {
  const simulation = device_type === 'IPCSIM'
  const number = simulation ? Number(device_id?.match(/\d+$/)?.[0] || 0) : 0
  const color = simulation ? '#c2410c' : '#0f766e'
  const core = number
    ? `<text x="16" y="21.5" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="${number > 9 ? 13 : 16}" fill="${color}">${number}</text>`
    : `<rect x="12" y="12" width="8" height="8" rx="1" fill="${color}"/>`
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color}"/><path d="${pins}" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><rect x="7" y="7" width="18" height="18" rx="3" fill="#fff"/>${core}</svg>`)}`
}

/** The tab names the device in every language, so switching language never touches it. */
export function showDeviceOnTab(device: DeviceIdentity) {
  document.title = `${device.device_id} · Smart Inventory`
  document.querySelector('meta[name="application-name"]')?.setAttribute('content', document.title)
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]') || document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }))
  link.href = deviceIcon(device)
}
