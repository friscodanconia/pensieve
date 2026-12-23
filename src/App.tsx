import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import Editor from './components/Editor'
import TabBar from './components/TabBar'
import MirrorView from './components/MirrorView'
import SettingsBar from './components/SettingsBar'
import AssistantPanel from './components/AssistantPanel'
import ObsidianSync from './components/ObsidianSync'
import AuthModal from './components/AuthModal'
import { useAuth } from './hooks/useAuth'
import { useSubscription } from './hooks/useSubscription'
import { useCredits } from './hooks/useCredits'
import { useDesktopUpdater } from './hooks/useDesktopUpdater'
import { fetchProjects, migrateLocalProjects } from './lib/db'
import { getErrorMessage } from './lib/errors'
import { getApiUrl } from './lib/api'
import {
  loadProjects,
  saveProjects,
  loadActiveProjectId,
  saveActiveProjectId,
  countWords,
  htmlToMarkdown,
  markdownToHtml,
  hasHtmlContent,
  exportProjectAsMarkdown,
  downloadMarkdownFile,
  createNewProject,
  syncProjectToSupabase,
  deleteProjectEverywhere,
} from './store'
import type { Project, ChatMessage } from './types'
import { TAB_ROLES, TAB_COLLECT, TAB_THINK, TAB_WRITE } from './types'

const isTauriApp = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

interface PendingPasteState {
  projectId: string
  pastedText: string
  prePasteHtml: string
  prePasteMarkdown: string
}

interface CollectUndoState {
  projectId: string
  previousHtml: string
}

interface CollectErrorState {
  projectId: string
  message: string
}

export default function App() {
  const auth = useAuth()
  const subscriptionStatus = useSubscription(auth.user)
  const { credits, displayCredits, hasCredits, updateFromResponse } = useCredits(auth.user)

  const [projects, setProjects] = useState<Project[]>(() => loadProjects())
  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    const saved = loadActiveProjectId()
    const loaded = loadProjects()
    if (saved && loaded.find(p => p.id === saved)) return saved
    return loaded[0]?.id || ''
  })
  const projectsRef = useRef(projects)
  useEffect(() => {
    projectsRef.current = projects
  }, [projects])
  const updater = useDesktopUpdater(() => saveProjects(projectsRef.current))
  const [focusMode, setFocusMode] = useState(false)
  const [settingsVisible, setSettingsVisible] = useState(false)
  const [assistantVisible, setAssistantVisible] = useState(false)
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1080 : false
  )
  const [titleEditing, setTitleEditing] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const editingProjectIdRef = useRef<string | null>(null)
  const [projectListOpen, setProjectListOpen] = useState(false)
  const [noteSearch, setNoteSearch] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [showAuth, setShowAuth] = useState(false)

  const [pendingPaste, setPendingPaste] = useState<PendingPasteState | null>(null)
  const [collectProcessingByProject, setCollectProcessingByProject] = useState<Record<string, boolean>>({})
  const [collectError, setCollectError] = useState<CollectErrorState | null>(null)
  const [collectUndo, setCollectUndo] = useState<CollectUndoState | null>(null)

  const projectIndex = projects.findIndex(p => p.id === activeProjectId)
  const project = projects[projectIndex] || projects[0]
  const currentProjectId = project?.id || activeProjectId
  const activeTab = project?.activeTab ?? TAB_COLLECT
  const currentContent = project?.tabs[activeTab]?.content || ''
  const tab0Content = project?.tabs[TAB_COLLECT]?.content ?? ''
  const tab2Content = project?.tabs[TAB_WRITE]?.content ?? ''
  const thinkContent = project?.thinkContent ?? project?.tabs[TAB_THINK]?.content ?? ''

  const collectHtmlRef = useRef(tab0Content)
  useEffect(() => {
    collectHtmlRef.current = tab0Content
  }, [tab0Content])

  // Track responsive mobile breakpoint (< 1080px)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1079px)')
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const wordCount = useMemo(() => {
    if (activeTab === TAB_THINK) {
      return countWords(tab2Content) || countWords(tab0Content)
    }
    return countWords(currentContent)
  }, [activeTab, tab0Content, tab2Content, currentContent])

  const collectMarkdown = useMemo(
    () => htmlToMarkdown(tab0Content, { omitDataUriImages: true }),
    [tab0Content]
  )
  const writeMarkdown = useMemo(
    () => htmlToMarkdown(tab2Content, { omitDataUriImages: true }),
    [tab2Content]
  )
  const currentMarkdown = useMemo(() => {
    if (activeTab === TAB_THINK) return thinkContent
    return htmlToMarkdown(currentContent)
  }, [activeTab, thinkContent, currentContent])

  // Build full context across Collect + Write + Think for the assistant
  const allTabsContext = useMemo(() => {
    if (!project) return ''
    const parts: string[] = []

    if (collectMarkdown.trim()) {
      const label = activeTab === TAB_COLLECT ? 'Collect — CURRENTLY EDITING' : 'Collect'
      parts.push(`[${label}]\n${collectMarkdown}\n[END Collect]`)
    }

    if (writeMarkdown.trim()) {
      const label = activeTab === TAB_WRITE ? 'Write — CURRENTLY EDITING' : 'Write'
      parts.push(`[${label}]\n${writeMarkdown}\n[END Write]`)
    }

    if (thinkContent.trim()) {
      parts.push(`[Think — LATEST REFLECTION]\n${thinkContent}\n[END Think]`)
    }

    return parts.join('\n\n')
  }, [project, collectMarkdown, writeMarkdown, thinkContent, activeTab])

  // Detect substantial paste inside Collect editor
  useEffect(() => {
    if (activeTab !== TAB_COLLECT || !currentProjectId) return

    let pasteTimer: ReturnType<typeof setTimeout> | null = null
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      if (!target?.closest('.tiptap')) return

      const text = e.clipboardData?.getData('text/plain') || ''
      if (text.trim().length <= 100) return

      const prePasteHtml = collectHtmlRef.current
      const prePasteMarkdown = htmlToMarkdown(prePasteHtml, { omitDataUriImages: true })

      if (pasteTimer) clearTimeout(pasteTimer)
      pasteTimer = setTimeout(() => {
        setCollectError(null)
        setPendingPaste({
          projectId: currentProjectId,
          pastedText: text.trim(),
          prePasteHtml,
          prePasteMarkdown,
        })
      }, 200)
    }

    document.addEventListener('paste', handlePaste)
    return () => {
      if (pasteTimer) clearTimeout(pasteTimer)
      document.removeEventListener('paste', handlePaste)
    }
  }, [activeTab, currentProjectId])

  // Non-destructive Collect extraction (from paste banner or manual button)
  const handleProcessCollect = useCallback(async (mode: 'paste' | 'manual') => {
    if (!project) return
    const targetProjectId = project.id
    const currentCollectHtml = project.tabs[TAB_COLLECT]?.content || ''
    const currentCollectMd = htmlToMarkdown(currentCollectHtml, { omitDataUriImages: true })
    const currentWriteMd = htmlToMarkdown(project.tabs[TAB_WRITE]?.content || '', { omitDataUriImages: true })

    const activePaste = mode === 'paste' && pendingPaste?.projectId === targetProjectId ? pendingPaste : null
    const newContent = activePaste ? activePaste.pastedText : currentCollectMd
    const existingSources = activePaste ? activePaste.prePasteMarkdown : ''

    if (!newContent.trim()) return

    setCollectProcessingByProject(prev => ({ ...prev, [targetProjectId]: true }))
    setCollectError(null)

    try {
      let result: string
      let accessToken: string | undefined
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      try {
        const { supabase, isSupabaseConfigured } = await import('./lib/supabase')
        if (isSupabaseConfigured()) {
          const { data: { session } } = await supabase.auth.getSession()
          accessToken = session?.access_token
          if (accessToken) {
            headers['Authorization'] = `Bearer ${accessToken}`
          }
        }
      } catch { /* no auth available */ }

      const useBackendApi = !isTauriApp || Boolean(accessToken)
      if (!useBackendApi) {
        const { invoke } = await import('@tauri-apps/api/core')
        result = await invoke('extract_source', {
          newContent,
          existingSources,
          draftContent: currentWriteMd,
        }) as string
      } else {
        const response = await fetch(getApiUrl('/api/extract'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            newContent,
            existingSources,
            draftContent: currentWriteMd,
          }),
        })
        if (!response.ok) {
          const errData = await response.json().catch(() => ({}))
          throw new Error(errData.error || `Extraction failed (${response.status})`)
        }
        updateFromResponse(response)
        const data = await response.json()
        result = data.reply
      }

      const extractedHtml = markdownToHtml(result)
      const baseHtml = activePaste ? activePaste.prePasteHtml : currentCollectHtml
      const nextHtml = hasHtmlContent(baseHtml)
        ? `${baseHtml}<hr>${extractedHtml}`
        : extractedHtml

      setCollectUndo({ projectId: targetProjectId, previousHtml: currentCollectHtml })
      setPendingPaste(prev => (prev?.projectId === targetProjectId ? null : prev))

      setProjects(prev => {
        const idx = prev.findIndex(p => p.id === targetProjectId)
        if (idx === -1) return prev
        const next = [...prev]
        const p = { ...next[idx] }
        const tabs = [...p.tabs]
        tabs[TAB_COLLECT] = {
          ...tabs[TAB_COLLECT],
          content: nextHtml,
          hasContent: hasHtmlContent(nextHtml),
        }
        p.tabs = tabs
        p.updatedAt = Date.now()
        next[idx] = p
        return next
      })
    } catch (err) {
      const message = getErrorMessage(err, 'Extraction failed. Please try again.')
      setCollectError({ projectId: targetProjectId, message })
    } finally {
      setCollectProcessingByProject(prev => ({ ...prev, [targetProjectId]: false }))
    }
  }, [project, pendingPaste, updateFromResponse])

  const handleUndoCollect = useCallback(() => {
    if (!collectUndo) return
    const { projectId: targetProjectId, previousHtml } = collectUndo
    setProjects(prev => {
      const idx = prev.findIndex(p => p.id === targetProjectId)
      if (idx === -1) return prev
      const next = [...prev]
      const p = { ...next[idx] }
      const tabs = [...p.tabs]
      tabs[TAB_COLLECT] = {
        ...tabs[TAB_COLLECT],
        content: previousHtml,
        hasContent: hasHtmlContent(previousHtml),
      }
      p.tabs = tabs
      p.updatedAt = Date.now()
      next[idx] = p
      return next
    })
    setCollectUndo(null)
  }, [collectUndo])

  // Save to localStorage on change
  useEffect(() => {
    saveProjects(projects)
  }, [projects])

  useEffect(() => {
    saveActiveProjectId(activeProjectId)
  }, [activeProjectId])

  // Sync current project to Supabase on change (per-project debounce in store)
  useEffect(() => {
    if (auth.user && project) {
      syncProjectToSupabase(auth.user.id, project)
    }
  }, [auth.user, project])

  // On sign-in: migrate local projects, then load from Supabase
  useEffect(() => {
    if (!auth.user || auth.loading) return

    async function syncOnLogin() {
      const localProjects = loadProjects()
      await migrateLocalProjects(auth.user!.id, localProjects)

      const cloudProjects = await fetchProjects(auth.user!.id)
      if (cloudProjects.length > 0) {
        const localById = new Map(localProjects.map(p => [p.id, p]))
        const merged = cloudProjects.map(cp => {
          const local = localById.get(cp.id)
          if (!local) return cp
          const sameThink = Boolean(cp.thinkContent && local.thinkContent && cp.thinkContent === local.thinkContent)
          return {
            ...cp,
            chatHistory: local.chatHistory ?? cp.chatHistory,
            thinkLastUpdated: sameThink ? local.thinkLastUpdated : cp.thinkLastUpdated,
            thinkSourceHash: sameThink ? local.thinkSourceHash : cp.thinkSourceHash,
          }
        })
        setProjects(merged)
        saveProjects(merged)
        if (!merged.find(p => p.id === activeProjectId)) {
          setActiveProjectId(merged[0].id)
        }
      }
    }

    syncOnLogin()
  }, [auth.user, auth.loading]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleContentChange = useCallback((html: string) => {
    setProjects(prev => {
      const idx = prev.findIndex(p => p.id === activeProjectId)
      if (idx === -1) return prev
      const next = [...prev]
      const p = { ...next[idx] }
      const tabs = [...p.tabs]
      tabs[activeTab] = {
        ...tabs[activeTab],
        content: html,
        hasContent: hasHtmlContent(html),
      }
      p.tabs = tabs
      p.updatedAt = Date.now()
      next[idx] = p
      return next
    })
  }, [activeProjectId, activeTab])

  const handleTabChange = useCallback((index: number) => {
    setProjects(prev => {
      const idx = prev.findIndex(p => p.id === activeProjectId)
      if (idx === -1) return prev
      const next = [...prev]
      const p = { ...next[idx] }
      p.activeTab = index
      next[idx] = p
      return next
    })
  }, [activeProjectId])

  const handleAnalysisComplete = useCallback((
    targetProjectId: string,
    result: string,
    timestamp: string,
    hash: string
  ) => {
    setProjects(prev => {
      const idx = prev.findIndex(p => p.id === targetProjectId)
      if (idx === -1) return prev
      const next = [...prev]
      const p = { ...next[idx] }
      const tabs = [...p.tabs]
      tabs[TAB_THINK] = {
        color: 'sage',
        content: result,
        hasContent: Boolean(result.trim()),
      }
      p.tabs = tabs
      p.thinkContent = result
      p.thinkLastUpdated = timestamp
      p.thinkSourceHash = hash
      p.updatedAt = Date.now()
      next[idx] = p
      return next
    })
  }, [])

  const handleMessagesChange = useCallback((targetProjectId: string, nextMessages: ChatMessage[]) => {
    setProjects(prev => {
      const idx = prev.findIndex(p => p.id === targetProjectId)
      if (idx === -1) return prev
      const next = [...prev]
      next[idx] = {
        ...next[idx],
        chatHistory: nextMessages,
        updatedAt: Date.now(),
      }
      return next
    })
  }, [])

  const startTitleEditing = useCallback((projectId: string, currentTitle: string) => {
    editingProjectIdRef.current = projectId
    setTitleDraft(currentTitle === 'Untitled' ? '' : currentTitle)
    setTitleEditing(true)
  }, [])

  const commitTitle = useCallback((draftOverride?: string) => {
    const targetId = editingProjectIdRef.current
    editingProjectIdRef.current = null
    setTitleEditing(false)
    if (!targetId) return

    const raw = draftOverride !== undefined ? draftOverride : titleDraft
    const finalTitle = raw.trim() || 'Untitled'

    setProjects(prev => {
      const idx = prev.findIndex(p => p.id === targetId)
      if (idx === -1) return prev
      if (prev[idx].title === finalTitle) return prev
      const next = [...prev]
      next[idx] = {
        ...next[idx],
        title: finalTitle,
        updatedAt: Date.now(),
      }
      return next
    })
  }, [titleDraft])

  const cancelTitleEditing = useCallback(() => {
    editingProjectIdRef.current = null
    setTitleEditing(false)
  }, [])

  const closeProjectList = useCallback(() => {
    setProjectListOpen(false)
    setNoteSearch('')
    setConfirmDeleteId(null)
  }, [])

  const handleNewProject = useCallback(() => {
    if (editingProjectIdRef.current) commitTitle()
    const newProj = createNewProject()
    setProjects(prev => [newProj, ...prev])
    setActiveProjectId(newProj.id)
    closeProjectList()
    startTitleEditing(newProj.id, newProj.title)
  }, [closeProjectList, commitTitle, startTitleEditing])

  const handleSwitchProject = useCallback((id: string) => {
    if (editingProjectIdRef.current) commitTitle()
    setActiveProjectId(id)
    closeProjectList()
  }, [closeProjectList, commitTitle])

  const handleDeleteProject = useCallback((id: string) => {
    if (projects.length <= 1) return
    if (editingProjectIdRef.current === id) cancelTitleEditing()
    const idx = projects.findIndex(p => p.id === id)
    setProjects(prev => prev.filter(p => p.id !== id))
    deleteProjectEverywhere(id, auth.user?.id)
    setConfirmDeleteId(null)
    if (id === activeProjectId) {
      const nextProject = projects[idx === 0 ? 1 : idx - 1]
      setActiveProjectId(nextProject.id)
    }
  }, [projects, activeProjectId, auth.user, cancelTitleEditing])

  // Global keyboard shortcuts: Cmd/Ctrl+Shift+F (Focus mode), Esc (exit Focus), Cmd/Ctrl+1/2/3 (tabs)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFocusMode(prev => !prev)
        return
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        if (e.key === '1') {
          e.preventDefault()
          handleTabChange(TAB_COLLECT)
          return
        }
        if (e.key === '2') {
          e.preventDefault()
          handleTabChange(TAB_THINK)
          return
        }
        if (e.key === '3') {
          e.preventDefault()
          handleTabChange(TAB_WRITE)
          return
        }
      }

      if (e.key === 'Escape') {
        if (titleEditing) {
          cancelTitleEditing()
          return
        }
        if (projectListOpen) {
          closeProjectList()
          return
        }
        if (focusMode && !showAuth) {
          setFocusMode(false)
        }
      }
    }

    document.addEventListener('keydown', handleGlobalKeyDown)
    return () => document.removeEventListener('keydown', handleGlobalKeyDown)
  }, [focusMode, projectListOpen, showAuth, titleEditing, handleTabChange, closeProjectList, cancelTitleEditing])

  const handleCopyTabMarkdown = useCallback(async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(currentMarkdown)
      return true
    } catch {
      return false
    }
  }, [currentMarkdown])

  const handleDownloadMarkdown = useCallback(() => {
    if (!project) return
    const md = exportProjectAsMarkdown(project)
    downloadMarkdownFile(project.title || 'Untitled', md)
  }, [project])

  const filteredProjects = useMemo(() => {
    const query = noteSearch.trim().toLowerCase()
    if (!query) return projects
    return projects.filter(p => {
      if (p.title.toLowerCase().includes(query)) return true
      const combinedText = p.tabs
        .map(t => t.content.replace(/<[^>]*>/g, ' '))
        .join(' ')
        .toLowerCase()
      if (combinedText.includes(query)) return true
      if (p.thinkContent?.toLowerCase().includes(query)) return true
      return false
    })
  }, [projects, noteSearch])

  function timeAgo(ts: number): string {
    const diff = Date.now() - ts
    const mins = Math.floor(diff / 60000)
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins}m ago`
    const hours = Math.floor(mins / 60)
    if (hours < 24) return `${hours}h ago`
    const days = Math.floor(hours / 24)
    return `${days}d ago`
  }

  if (!project) return null

  const isCollectProcessing = Boolean(collectProcessingByProject[project.id])
  const showPasteBanner = activeTab === TAB_COLLECT && pendingPaste?.projectId === project.id
  const showCollectError = activeTab === TAB_COLLECT && collectError?.projectId === project.id
  const showCollectUndo = activeTab === TAB_COLLECT && collectUndo?.projectId === project.id
  const canManualExtract =
    activeTab === TAB_COLLECT &&
    !showPasteBanner &&
    !isCollectProcessing &&
    collectMarkdown.trim().length > 0

  return (
    <div
      className={focusMode ? 'focus-mode' : ''}
      style={{
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        background: 'var(--bg-primary)',
      }}
    >
      {/* Settings Bar */}
      <SettingsBar
        projectTitle={project.title}
        wordCount={wordCount}
        focusMode={focusMode}
        onFocusToggle={() => setFocusMode(!focusMode)}
        visible={settingsVisible}
        onToggleVisible={() => setSettingsVisible(!settingsVisible)}
        assistantVisible={assistantVisible}
        isMobile={isMobile}
        activeTabLabel={TAB_ROLES[activeTab]?.label || 'Note'}
        onCopyTabMarkdown={handleCopyTabMarkdown}
        onDownloadMarkdown={handleDownloadMarkdown}
        updater={updater}
        user={auth.user}
        onSignIn={() => setShowAuth(true)}
        onSignOut={() => auth.signOut()}
      />

      {/* Desktop layout wrapper — shifts centering area left when Assistant sidebar is open */}
      <div
        style={{
          flex: 1,
          width: '100%',
          paddingRight: !isMobile && assistantVisible ? '380px' : '0px',
          transition: 'padding-right 0.3s ease',
          display: 'flex',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            flex: 1,
            maxWidth: '680px',
            width: '100%',
            padding: settingsVisible
              ? (isMobile ? '64px 16px 120px' : '72px 24px 120px')
              : (isMobile ? '36px 16px 120px' : '48px 24px 120px'),
            transition: 'padding 0.25s ease',
          }}
        >
          {/* Brand */}
          <div className="focus-chrome" style={{ textAlign: 'center', marginBottom: '24px' }}>
            <h1 style={{
              fontFamily: "'Lora', 'Georgia', serif",
              fontSize: '32px',
              fontWeight: 700,
              color: 'var(--text-primary)',
              letterSpacing: '-0.5px',
              margin: 0,
            }}>
              Pensieve
            </h1>
          </div>

          {/* Project Title + Switcher */}
          <div className="focus-chrome" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
            {titleEditing ? (
              <input
                key={project.id}
                type="text"
                className="note-title-input"
                value={titleDraft}
                placeholder="Untitled"
                aria-label="Note title"
                onChange={e => setTitleDraft(e.target.value)}
                onBlur={e => commitTitle(e.currentTarget.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitTitle(e.currentTarget.value)
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    cancelTitleEditing()
                  }
                }}
                autoFocus
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: 'none',
                  background: 'transparent',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '16px',
                  fontWeight: 500,
                  color: 'var(--text-primary)',
                  outline: 'none',
                  padding: '0',
                }}
              />
            ) : (
              <div
                onClick={() => startTitleEditing(project.id, project.title)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '16px',
                  fontWeight: 500,
                  color: project.title === 'Untitled' ? 'var(--text-secondary)' : 'var(--text-primary)',
                  cursor: 'text',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {project.title || 'Untitled'}
              </div>
            )}

            {/* Project switcher button */}
            <button
              onClick={() => {
                if (projectListOpen) closeProjectList()
                else setProjectListOpen(true)
              }}
              style={{
                background: projectListOpen ? 'rgba(0,0,0,0.06)' : 'none',
                border: '1px solid var(--border-color)',
                borderRadius: '6px',
                padding: '4px 10px',
                cursor: 'pointer',
                fontFamily: "'Inter', sans-serif",
                fontSize: '12px',
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: '10px' }}>▼</span>
              {projects.length} {projects.length === 1 ? 'note' : 'notes'}
            </button>
          </div>

          {/* Project List Dropdown */}
          {projectListOpen && (
            <>
              {/* Backdrop */}
              <div
                onClick={closeProjectList}
                style={{ position: 'fixed', inset: 0, zIndex: 19 }}
              />
              <div
                style={{
                  position: 'relative',
                  zIndex: 20,
                  background: 'var(--panel-bg)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '10px',
                  boxShadow: '0 8px 32px rgba(0,0,0,0.08)',
                  padding: '6px',
                  marginBottom: '16px',
                  maxHeight: '360px',
                  overflowY: 'auto',
                }}
              >
                {/* Search + New Note row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 6px' }}>
                  <input
                    type="text"
                    value={noteSearch}
                    onChange={e => setNoteSearch(e.target.value)}
                    placeholder="Search notes..."
                    style={{
                      flex: 1,
                      minWidth: 0,
                      padding: '6px 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--border-color)',
                      background: 'var(--bg-primary)',
                      fontFamily: "'Inter', sans-serif",
                      fontSize: '12px',
                      color: 'var(--text-primary)',
                      outline: 'none',
                    }}
                  />
                  <button
                    onClick={handleNewProject}
                    style={{
                      padding: '6px 10px',
                      border: 'none',
                      borderRadius: '6px',
                      background: 'rgba(122, 172, 122, 0.14)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontFamily: "'Inter', sans-serif",
                      fontSize: '12px',
                      fontWeight: 500,
                      color: 'var(--tab-sage)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span style={{ fontSize: '14px', lineHeight: 1 }}>+</span>
                    New note
                  </button>
                </div>

                <div style={{ height: '1px', background: 'var(--border-color)', margin: '6px 6px' }} />

                {filteredProjects.length === 0 ? (
                  <div style={{
                    padding: '14px 12px',
                    textAlign: 'center',
                    fontSize: '12px',
                    color: 'var(--text-muted)',
                    fontFamily: "'Inter', sans-serif",
                  }}>
                    No notes match &ldquo;{noteSearch}&rdquo;
                  </div>
                ) : (
                  filteredProjects.map(p => {
                    const isActive = p.id === activeProjectId
                    const isConfirmingDelete = confirmDeleteId === p.id
                    const tabsWithContent = p.tabs.filter(t => t.hasContent).length
                    const tabLabels = p.tabs
                      .map((t, i) => t.hasContent ? TAB_ROLES[i]?.label : null)
                      .filter(Boolean)

                    return (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleSwitchProject(p.id)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            handleSwitchProject(p.id)
                          }
                        }}
                        style={{
                          width: '100%',
                          padding: '10px 12px',
                          borderRadius: '7px',
                          background: isActive ? 'rgba(0,0,0,0.04)' : 'transparent',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          textAlign: 'left',
                        }}
                        onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = 'rgba(0,0,0,0.03)' }}
                        onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'transparent' }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{
                            fontFamily: "'Inter', sans-serif",
                            fontSize: '13px',
                            fontWeight: isActive ? 600 : 400,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}>
                            {p.title}
                          </div>
                          <div style={{
                            fontFamily: "'Inter', sans-serif",
                            fontSize: '11px',
                            color: 'var(--text-muted)',
                            marginTop: '2px',
                          }}>
                            {timeAgo(p.updatedAt)}
                            {tabsWithContent > 0 && (
                              <span> · {tabLabels.join(', ')}</span>
                            )}
                          </div>
                        </div>

                        {projects.length > 1 && (
                          isConfirmingDelete ? (
                            <div
                              style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}
                              onClick={e => e.stopPropagation()}
                            >
                              <button
                                onClick={() => handleDeleteProject(p.id)}
                                style={{
                                  background: 'var(--tab-coral)',
                                  color: '#fff',
                                  border: 'none',
                                  borderRadius: '4px',
                                  padding: '3px 8px',
                                  fontSize: '11px',
                                  fontFamily: "'Inter', sans-serif",
                                  fontWeight: 500,
                                  cursor: 'pointer',
                                }}
                              >
                                Delete
                              </button>
                              <button
                                onClick={() => setConfirmDeleteId(null)}
                                style={{
                                  background: 'none',
                                  color: 'var(--text-muted)',
                                  border: '1px solid var(--border-color)',
                                  borderRadius: '4px',
                                  padding: '3px 7px',
                                  fontSize: '11px',
                                  fontFamily: "'Inter', sans-serif",
                                  cursor: 'pointer',
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                setConfirmDeleteId(p.id)
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: 'var(--text-muted)',
                                fontSize: '14px',
                                lineHeight: 1,
                                padding: '2px 6px',
                                borderRadius: '4px',
                                opacity: 0.55,
                                cursor: 'pointer',
                              }}
                              onMouseEnter={e => {
                                e.currentTarget.style.opacity = '1'
                                e.currentTarget.style.color = 'var(--tab-coral)'
                              }}
                              onMouseLeave={e => {
                                e.currentTarget.style.opacity = '0.55'
                                e.currentTarget.style.color = 'var(--text-muted)'
                              }}
                              title="Delete note"
                              aria-label={`Delete ${p.title}`}
                            >
                              ×
                            </button>
                          )
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </>
          )}

          {/* Tab Bar */}
          <div className="focus-chrome" style={{ marginBottom: '32px' }}>
            <TabBar
              tabs={project.tabs}
              activeTab={activeTab}
              onTabChange={handleTabChange}
            />
          </div>

          {/* Collect Paste Extraction Banner */}
          {(showPasteBanner || isCollectProcessing) && activeTab === TAB_COLLECT && (
            <div
              className="focus-chrome"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '8px',
                padding: '10px 14px',
                marginBottom: '16px',
                background: 'var(--code-bg)',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                fontSize: '13px',
                fontFamily: "'Inter', sans-serif",
                color: 'var(--text-secondary)',
              }}
            >
              {isCollectProcessing ? (
                <span>Extracting key points...</span>
              ) : (
                <>
                  <span>Pasted material detected. Extract key points below your notes?</span>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      onClick={() => setPendingPaste(null)}
                      style={{
                        background: 'none',
                        border: '1px solid var(--border-color)',
                        borderRadius: '6px',
                        padding: '4px 12px',
                        cursor: 'pointer',
                        fontSize: '12px',
                        color: 'var(--text-muted)',
                        fontFamily: "'Inter', sans-serif",
                      }}
                    >
                      Keep raw
                    </button>
                    <button
                      onClick={() => void handleProcessCollect('paste')}
                      style={{
                        background: 'var(--text-primary)',
                        border: 'none',
                        borderRadius: '6px',
                        padding: '4px 12px',
                        cursor: 'pointer',
                        fontSize: '12px',
                        color: 'var(--bg-primary)',
                        fontFamily: "'Inter', sans-serif",
                        fontWeight: 500,
                      }}
                    >
                      Extract &amp; append
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Collect Extraction Error Banner */}
          {showCollectError && collectError && (
            <div
              className="focus-chrome"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                padding: '10px 14px',
                marginBottom: '16px',
                background: 'var(--tab-coral-light)',
                borderRadius: '8px',
                fontSize: '12px',
                fontFamily: "'Inter', sans-serif",
                color: 'var(--tab-coral)',
              }}
            >
              <span>{collectError.message}</span>
              <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                <button
                  onClick={() => void handleProcessCollect(pendingPaste?.projectId === project.id ? 'paste' : 'manual')}
                  style={{
                    background: 'var(--tab-coral)',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    cursor: 'pointer',
                    fontSize: '11px',
                    color: '#fff',
                    fontFamily: "'Inter', sans-serif",
                    fontWeight: 500,
                  }}
                >
                  Retry
                </button>
                <button
                  onClick={() => setCollectError(null)}
                  style={{
                    background: 'none',
                    border: '1px solid var(--tab-coral)',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    cursor: 'pointer',
                    fontSize: '11px',
                    color: 'var(--tab-coral)',
                    fontFamily: "'Inter', sans-serif",
                  }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Collect 1-click Undo Banner */}
          {showCollectUndo && (
            <div
              className="focus-chrome"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '8px 12px',
                marginBottom: '16px',
                background: 'var(--tab-sage-light)',
                borderRadius: '8px',
                fontSize: '12px',
                fontFamily: "'Inter', sans-serif",
                color: 'var(--text-primary)',
              }}
            >
              <span>Extracted points appended to Collect.</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  onClick={handleUndoCollect}
                  style={{
                    background: 'var(--text-primary)',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    cursor: 'pointer',
                    fontSize: '11px',
                    color: 'var(--bg-primary)',
                    fontFamily: "'Inter', sans-serif",
                    fontWeight: 500,
                  }}
                >
                  Undo
                </button>
                <button
                  onClick={() => setCollectUndo(null)}
                  style={{
                    background: 'none',
                    border: '1px solid var(--border-color)',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    cursor: 'pointer',
                    fontSize: '11px',
                    color: 'var(--text-secondary)',
                    fontFamily: "'Inter', sans-serif",
                  }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Manual Extract & organize button on Collect */}
          {canManualExtract && (
            <div
              className="focus-chrome"
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                marginBottom: '12px',
              }}
            >
              <button
                onClick={() => void handleProcessCollect('manual')}
                style={{
                  background: 'none',
                  border: '1px solid var(--border-color)',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontFamily: "'Inter', sans-serif",
                  color: 'var(--text-secondary)',
                }}
              >
                Extract &amp; organize
              </button>
            </div>
          )}

          {/* Editor or Think View */}
          {activeTab === TAB_THINK ? (
            <MirrorView
              projectId={project.id}
              draftMarkdown={writeMarkdown}
              sourcesMarkdown={collectMarkdown}
              projectTitle={project.title}
              analysis={thinkContent}
              lastUpdated={project.thinkLastUpdated ?? null}
              sourceHash={project.thinkSourceHash || ''}
              onAnalysisComplete={handleAnalysisComplete}
              user={auth.user}
              subscriptionStatus={subscriptionStatus}
              credits={credits}
              onSignIn={() => setShowAuth(true)}
              onCreditUpdate={updateFromResponse}
            />
          ) : (
            <Editor
              content={currentContent}
              onChange={handleContentChange}
              tabIndex={activeTab}
            />
          )}

          {/* Status bar */}
          <div
            className="focus-chrome"
            style={{
              marginTop: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '11px',
              color: 'var(--text-muted)',
              fontFamily: "'Inter', sans-serif",
              borderTop: '1px solid var(--border-color)',
              paddingTop: '12px',
            }}
          >
            <span>
              {wordCount} {wordCount === 1 ? 'word' : 'words'}
              {wordCount > 0 && ` · ${Math.max(1, Math.ceil(wordCount / 230))} min read`}
              {!isTauriApp && hasCredits && displayCredits && ` · ${displayCredits}`}
            </span>
            <ObsidianSync
              projectId={project.id}
              projectTitle={project.title}
              markdown={currentMarkdown}
              tabIndex={activeTab}
              tabColor={project.tabs[activeTab]?.color || 'amber'}
              userEmail={auth.user?.email || null}
            />
          </div>
        </div>
      </div>

      {/* Desktop Update Toast (Tauri only) */}
      {isTauriApp &&
        !updater.dismissed &&
        (updater.status === 'available' || updater.status === 'downloading' || updater.status === 'ready') && (
        <div
          className="focus-chrome"
          style={{
            position: 'fixed',
            bottom: focusMode ? '70px' : '24px',
            left: '24px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '8px 12px',
            borderRadius: '12px',
            background: '#2a2520',
            color: '#e8ddd0',
            boxShadow: '0 4px 20px rgba(0,0,0,0.2)',
            fontFamily: "'Inter', sans-serif",
            fontSize: '12px',
            zIndex: 60,
          }}
        >
          <span>
            {updater.status === 'downloading'
              ? `Downloading v${updater.availableVersion} (${updater.progress}%)...`
              : updater.status === 'ready'
                ? 'Installing & restarting...'
                : `Pensieve v${updater.availableVersion} is available`}
          </span>
          {updater.status === 'available' && (
            <>
              <button
                onClick={() => void updater.installUpdate()}
                style={{
                  background: '#e8705a',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '11px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Update &amp; Restart
              </button>
              <button
                onClick={updater.dismiss}
                style={{
                  background: 'none',
                  color: '#bfb4a6',
                  border: '1px solid #4a423a',
                  borderRadius: '6px',
                  padding: '4px 8px',
                  fontSize: '11px',
                  cursor: 'pointer',
                }}
              >
                Later
              </button>
            </>
          )}
        </div>
      )}

      {/* Focus Mode Exit Pill */}
      {focusMode && (
        <button
          onClick={() => setFocusMode(false)}
          style={{
            position: 'fixed',
            bottom: '24px',
            left: '24px',
            height: '36px',
            padding: '0 14px',
            borderRadius: '18px',
            background: 'rgba(42, 37, 32, 0.85)',
            color: '#e8ddd0',
            border: 'none',
            boxShadow: '0 2px 12px rgba(0,0,0,0.15)',
            fontFamily: "'Inter', sans-serif",
            fontSize: '12px',
            fontWeight: 500,
            cursor: 'pointer',
            zIndex: 60,
          }}
          title="Exit Focus mode (Esc)"
        >
          Exit Focus
        </button>
      )}

      {/* Assistant Panel */}
      <AssistantPanel
        visible={assistantVisible}
        onToggle={() => setAssistantVisible(!assistantVisible)}
        editorContent={allTabsContext}
        projectId={project.id}
        messages={project.chatHistory || []}
        onMessagesChange={handleMessagesChange}
        isMobile={isMobile}
        user={auth.user}
        subscriptionStatus={subscriptionStatus}
        credits={credits}
        onSignIn={() => setShowAuth(true)}
        onCreditUpdate={updateFromResponse}
      />

      {/* Auth Modal — not needed in native app */}
      {!isTauriApp && showAuth && (
        <AuthModal
          auth={auth}
          onClose={() => setShowAuth(false)}
        />
      )}
    </div>
  )
}
