import { useState, useEffect, useRef, useCallback } from 'react'
import { SaveIcon } from './Icons'
import { TAB_ROLES, TAB_WRITE } from '../types'

interface ObsidianSyncProps {
  projectId: string
  projectTitle: string
  markdown: string
  tabIndex: number
  tabColor: string
  userEmail: string | null
}

interface SyncSnapshot {
  projectId: string
  projectTitle: string
  markdown: string
  tabIndex: number
  tabColor: string
}

const OWNER_EMAIL = import.meta.env.VITE_OWNER_EMAIL || ''

// Check at call time, not module load time — Tauri may inject globals after module eval
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

type SyncStatus = 'idle' | 'saving' | 'saved' | 'error' | 'offline' | 'retrying'

async function tauriInvoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke(cmd, args)
}

function snapshotKey(projectId: string, tabIndex: number): string {
  return `${projectId}:${tabIndex}`
}

export default function ObsidianSync({
  projectId,
  projectTitle,
  markdown,
  tabIndex,
  tabColor,
  userEmail,
}: ObsidianSyncProps) {
  const tauri = isTauri()
  // Compute visibility before hooks and use it as a guard inside effects (Rules of Hooks)
  const shouldShow = tauri || !OWNER_EMAIL || userEmail === OWNER_EMAIL

  const [status, setStatus] = useState<SyncStatus>('idle')
  const [lastSaved, setLastSaved] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const [vaultExists, setVaultExists] = useState(true)

  // Track previous snapshot and last saved content per project+tab
  const prevSnapshotRef = useRef<SyncSnapshot>({
    projectId,
    projectTitle,
    markdown,
    tabIndex,
    tabColor,
  })
  const pendingRef = useRef(false)
  const lastSavedByKeyRef = useRef<Map<string, string>>(new Map())

  const buildPayload = useCallback((snapshot: SyncSnapshot) => {
    const tabLabel = TAB_ROLES[snapshot.tabIndex]?.label || 'Note'
    const safeTitle = snapshot.projectTitle?.trim() || 'Untitled'
    const filename = snapshot.tabIndex === TAB_WRITE
      ? `${safeTitle}.md`
      : `${safeTitle} - ${tabLabel}.md`

    const frontmatter = `---
title: "${safeTitle.replace(/"/g, '\\"')}"
tab: ${tabLabel}
color: ${snapshot.tabColor}
updated: ${new Date().toISOString()}
source: pensieve
---

`

    return { filename, content: frontmatter + snapshot.markdown }
  }, [])

  const saveSnapshot = useCallback(async (snapshot: SyncSnapshot, retry = 0): Promise<boolean> => {
    if (!snapshot.markdown.trim()) return true

    const payload = buildPayload(snapshot)
    const key = snapshotKey(snapshot.projectId, snapshot.tabIndex)

    try {
      if (retry > 0) setStatus('retrying')
      else setStatus('saving')

      pendingRef.current = true

      if (isTauri()) {
        const result = await tauriInvoke('save_to_vault', {
          filename: payload.filename,
          content: payload.content,
        }) as string
        if (result.includes('skipped')) {
          setVaultExists(false)
          pendingRef.current = false
          setStatus('idle')
          return true
        }
      } else {
        const response = await fetch('/api/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
      }

      pendingRef.current = false
      lastSavedByKeyRef.current.set(key, snapshot.markdown)
      setRetryCount(0)
      setStatus('saved')
      setLastSaved(new Date().toLocaleTimeString())
      setTimeout(() => setStatus('idle'), 2000)
      return true
    } catch {
      if (retry < 2) {
        await new Promise(r => setTimeout(r, (retry + 1) * 2000))
        return saveSnapshot(snapshot, retry + 1)
      }
      pendingRef.current = false
      setRetryCount(retry)
      setStatus(isTauri() ? 'error' : 'offline')
      return false
    }
  }, [buildPayload])

  // Check if vault exists on first render (Tauri only)
  useEffect(() => {
    if (!shouldShow || !tauri) return
    tauriInvoke('get_vault_path', {}).then((path) => {
      if (path) setVaultExists(true)
    }).catch(() => setVaultExists(false))
  }, [shouldShow, tauri])

  // Flush previous tab/note snapshot on switch before updating prevSnapshotRef,
  // and schedule debounced save for current content changes
  useEffect(() => {
    const prev = prevSnapshotRef.current
    const current: SyncSnapshot = { projectId, projectTitle, markdown, tabIndex, tabColor }
    const switched = prev.projectId !== projectId || prev.tabIndex !== tabIndex

    let flushTimer: ReturnType<typeof setTimeout> | null = null

    if (shouldShow && switched) {
      const prevKey = snapshotKey(prev.projectId, prev.tabIndex)
      const prevSaved = lastSavedByKeyRef.current.get(prevKey)
      if (pendingRef.current && prev.markdown.trim() && prevSaved !== prev.markdown) {
        flushTimer = setTimeout(() => {
          void saveSnapshot(prev)
        }, 0)
      }
    }

    prevSnapshotRef.current = current

    if (!shouldShow || !markdown.trim()) {
      return () => {
        if (flushTimer) clearTimeout(flushTimer)
      }
    }

    const currentKey = snapshotKey(projectId, tabIndex)
    if (markdown === lastSavedByKeyRef.current.get(currentKey)) {
      return () => {
        if (flushTimer) clearTimeout(flushTimer)
      }
    }

    pendingRef.current = true
    const timer = setTimeout(() => {
      void saveSnapshot(current)
    }, 2000)

    return () => {
      if (flushTimer) clearTimeout(flushTimer)
      clearTimeout(timer)
    }
  }, [shouldShow, projectId, projectTitle, markdown, tabIndex, tabColor, saveSnapshot])

  // Flush on page close / navigate away
  useEffect(() => {
    if (!shouldShow) return
    const handleBeforeUnload = () => {
      if (!pendingRef.current) return
      const current = prevSnapshotRef.current
      const key = snapshotKey(current.projectId, current.tabIndex)
      if (!current.markdown.trim() || current.markdown === lastSavedByKeyRef.current.get(key)) return

      const payload = buildPayload(current)

      if (isTauri()) {
        tauriInvoke('save_to_vault', { filename: payload.filename, content: payload.content }).catch(() => {})
      } else {
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' })
        navigator.sendBeacon('/api/save', blob)
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && pendingRef.current) {
        const current = prevSnapshotRef.current
        const key = snapshotKey(current.projectId, current.tabIndex)
        if (current.markdown.trim() && current.markdown !== lastSavedByKeyRef.current.get(key)) {
          void saveSnapshot(current)
        }
      }
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [shouldShow, buildPayload, saveSnapshot])

  // In Tauri, it's always the owner's machine — skip email gate
  // On web, only show for the owner
  if (!shouldShow) return null

  // Hide sync UI entirely if no vault found
  if (tauri && !vaultExists) return null

  const statusColors: Record<SyncStatus, string> = {
    idle: 'var(--text-muted)',
    saving: 'var(--tab-amber)',
    saved: 'var(--tab-sage)',
    error: 'var(--tab-coral)',
    offline: 'var(--tab-coral)',
    retrying: 'var(--tab-amber)',
  }

  const statusText: Record<SyncStatus, string> = {
    idle: lastSaved ? `Synced ${lastSaved}` : (tauri ? 'Vault sync' : 'Cloud sync'),
    saving: tauri ? 'Saving to vault...' : 'Syncing...',
    saved: tauri ? 'Saved to vault' : 'Synced',
    error: `Sync failed${retryCount > 0 ? ` (${retryCount} retries)` : ''} — will retry`,
    offline: 'Offline — saved locally',
    retrying: 'Retrying...',
  }

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        fontSize: '11px',
        color: statusColors[status],
        fontFamily: "'IBM Plex Mono', monospace",
        transition: 'color 0.3s',
        cursor: status === 'error' || status === 'offline' ? 'pointer' : 'default',
      }}
      title={
        status === 'error' || status === 'offline'
          ? 'Click to retry sync'
          : tauri ? 'Auto-saves to Obsidian vault' : 'Auto-syncs to GitHub → Obsidian vault'
      }
      onClick={() => {
        if (status === 'error' || status === 'offline') {
          void saveSnapshot(prevSnapshotRef.current)
        }
      }}
    >
      <SaveIcon />
      <span>{statusText[status]}</span>
    </div>
  )
}
