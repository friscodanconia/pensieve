import { useState, useEffect, useRef, useCallback } from 'react'
import type { Update } from '@tauri-apps/plugin-updater'
import { getErrorMessage } from '../lib/errors'

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export type DesktopUpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'ready'
  | 'error'

export interface DesktopUpdaterState {
  isDesktop: boolean
  currentVersion: string
  status: DesktopUpdaterStatus
  availableVersion: string | null
  releaseNotes: string | null
  progress: number
  error: string | null
  dismissed: boolean
  checkForUpdates: (interactive?: boolean) => Promise<void>
  installUpdate: () => Promise<void>
  dismiss: () => void
}

export function useDesktopUpdater(onBeforeRelaunch?: () => void): DesktopUpdaterState {
  const isDesktop = isTauri()
  const [currentVersion, setCurrentVersion] = useState('')
  const [status, setStatus] = useState<DesktopUpdaterStatus>('idle')
  const [availableVersion, setAvailableVersion] = useState<string | null>(null)
  const [releaseNotes, setReleaseNotes] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)

  const pendingUpdateRef = useRef<Update | null>(null)
  const onBeforeRelaunchRef = useRef(onBeforeRelaunch)
  const checkingRef = useRef(false)
  const installingRef = useRef(false)

  useEffect(() => {
    onBeforeRelaunchRef.current = onBeforeRelaunch
  }, [onBeforeRelaunch])

  const checkForUpdates = useCallback(async (interactive = true) => {
    if (!isTauri() || checkingRef.current || installingRef.current) return
    checkingRef.current = true

    if (interactive) {
      setStatus('checking')
      setError(null)
    }

    try {
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await check()

      if (update) {
        const previous = pendingUpdateRef.current
        if (previous && previous !== update) {
          await previous.close().catch(() => {})
        }
        pendingUpdateRef.current = update
        setAvailableVersion(update.version)
        setReleaseNotes(update.body || null)
        setProgress(0)
        setDismissed(false)
        setStatus('available')
      } else {
        setAvailableVersion(null)
        setReleaseNotes(null)
        setStatus(interactive ? 'up-to-date' : 'idle')
      }
    } catch (err) {
      if (interactive) {
        setError(getErrorMessage(err, 'Update check failed.'))
        setStatus('error')
      }
    } finally {
      checkingRef.current = false
    }
  }, [])

  const installUpdate = useCallback(async () => {
    const update = pendingUpdateRef.current
    if (!isTauri() || !update || installingRef.current) return

    installingRef.current = true
    setStatus('downloading')
    setError(null)
    setProgress(0)

    let totalBytes = 0
    let downloadedBytes = 0

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength || 0
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength
          if (totalBytes > 0) {
            setProgress(Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)))
          }
        } else if (event.event === 'Finished') {
          setProgress(100)
        }
      })

      setStatus('ready')
      onBeforeRelaunchRef.current?.()

      const { relaunch } = await import('@tauri-apps/plugin-process')
      await relaunch()
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to install update.'))
      setStatus('error')
    } finally {
      installingRef.current = false
    }
  }, [])

  const dismiss = useCallback(() => {
    setDismissed(true)
  }, [])

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false

    import('@tauri-apps/api/app')
      .then(({ getVersion }) => getVersion())
      .then((ver) => {
        if (!cancelled) setCurrentVersion(ver)
      })
      .catch(() => {})

    const timer = setTimeout(() => {
      if (!cancelled) {
        void checkForUpdates(false)
      }
    }, 4000)

    return () => {
      cancelled = true
      clearTimeout(timer)
      const pending = pendingUpdateRef.current
      pendingUpdateRef.current = null
      if (pending) {
        pending.close().catch(() => {})
      }
    }
  }, [checkForUpdates])

  return {
    isDesktop,
    currentVersion,
    status,
    availableVersion,
    releaseNotes,
    progress,
    error,
    dismissed,
    checkForUpdates,
    installUpdate,
    dismiss,
  }
}
