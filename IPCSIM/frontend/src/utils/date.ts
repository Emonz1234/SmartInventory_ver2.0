import { getLocale, BUSINESS_TIME_ZONE, formatDateTime as sharedDateTime } from '../../../../Server/frontend/src/locales/core.js'

const isVietnamFormattedDate = (value: string): boolean => {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
}

export const parseVietnamDate = (value?: string | number | null): Date | null => {
  if (value === null || value === undefined || value === '') return null

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    const date = new Date(Math.abs(value) < 1e12 ? value * 1000 : value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  const trimmed = value.trim()
  if (isVietnamFormattedDate(trimmed)) {
    const date = new Date(trimmed.replace(' ', 'T') + '+07:00')
    return Number.isNaN(date.getTime()) ? null : date
  }

  const date = new Date(trimmed)
  return Number.isNaN(date.getTime()) ? null : date
}

export const formatDateTime = (value?: string | number | null): string => {
  if (value === null || value === undefined || value === '') return '--'
  if (typeof value === 'number') {
    const date = parseVietnamDate(value)
    return date ? sharedDateTime(date.toISOString()) : '--'
  }
  const trimmed = value.trim()


  const date = parseVietnamDate(trimmed)
  return date ? sharedDateTime(date.toISOString()) : trimmed
}

export const formatTimeShort = (value?: string | number | null): string => {
  if (value === null || value === undefined || value === '') return '--'

  const date = parseVietnamDate(value)
  if (!date) return '--'

  return new Intl.DateTimeFormat(getLocale(), { timeZone: BUSINESS_TIME_ZONE, hour: '2-digit', minute: '2-digit' }).format(date)
}
