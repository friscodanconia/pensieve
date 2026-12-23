const DEFAULT_DESKTOP_API_BASE_URL = 'https://dear-hermes.vercel.app'

export function isTauriApp(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function getApiBaseUrl(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '')
  if (configured) return configured
  if (isTauriApp()) return DEFAULT_DESKTOP_API_BASE_URL
  return ''
}

export function getApiUrl(path: string): string {
  const base = getApiBaseUrl()
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return base ? `${base}${normalizedPath}` : normalizedPath
}
