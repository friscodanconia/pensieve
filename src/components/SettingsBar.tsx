import { useState, useRef, useEffect } from 'react'
import { FocusIcon, HelpIcon, UserIcon, EyeIcon, EyeOffIcon, ExportIcon, SettingsIcon } from './Icons'
import type { User } from '@supabase/supabase-js'
import type { DesktopUpdaterState } from '../hooks/useDesktopUpdater'
import { getErrorMessage } from '../lib/errors'

interface DesktopSettingsInfo {
  vaultPath: string
  vaultExists: boolean
  hasApiKey: boolean
  apiKeySource: string
  apiKeyPreview: string
}

interface SettingsBarProps {
  projectTitle: string
  wordCount: number
  focusMode: boolean
  onFocusToggle: () => void
  visible: boolean
  onToggleVisible: () => void
  assistantVisible: boolean
  isMobile: boolean
  activeTabLabel: string
  onCopyTabMarkdown: () => Promise<boolean> | boolean
  onDownloadMarkdown: () => void
  updater?: DesktopUpdaterState
  user: User | null
  onSignIn: () => void
  onSignOut: () => void
}

const SHORTCUTS = [
  { keys: 'Cmd+1 / 2 / 3', action: 'Switch Collect / Think / Write' },
  { keys: 'Cmd+Shift+F', action: 'Toggle Focus mode' },
  { keys: 'Cmd+K', action: 'Insert or edit link' },
  { keys: 'Cmd+B', action: 'Bold' },
  { keys: 'Cmd+I', action: 'Italic' },
  { keys: 'Cmd+Z', action: 'Undo' },
  { keys: 'Cmd+Shift+Z', action: 'Redo' },
]

const MARKDOWN = [
  { syntax: '#', action: 'Heading' },
  { syntax: '**text**', action: 'Bold' },
  { syntax: '*text*', action: 'Italic' },
  { syntax: '~~text~~', action: 'Strikethrough' },
  { syntax: '`code`', action: 'Inline code' },
  { syntax: '>', action: 'Blockquote' },
  { syntax: '-', action: 'Bullet list' },
  { syntax: '1.', action: 'Numbered list' },
  { syntax: '---', action: 'Divider' },
  { syntax: '[text](url)', action: 'Link' },
]

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export default function SettingsBar({
  projectTitle,
  wordCount,
  focusMode,
  onFocusToggle,
  visible,
  onToggleVisible,
  assistantVisible,
  isMobile,
  activeTabLabel,
  onCopyTabMarkdown,
  onDownloadMarkdown,
  updater,
  user,
  onSignIn,
  onSignOut,
}: SettingsBarProps) {
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [showUserMenu, setShowUserMenu] = useState(false)
  const [showExportMenu, setShowExportMenu] = useState(false)
  const [copiedFeedback, setCopiedFeedback] = useState(false)
  const [showDesktopSettings, setShowDesktopSettings] = useState(false)
  const [desktopSettings, setDesktopSettings] = useState<DesktopSettingsInfo | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [vaultPathInput, setVaultPathInput] = useState('')
  const [desktopFeedback, setDesktopFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [savingDesktop, setSavingDesktop] = useState(false)

  const shortcutsRef = useRef<HTMLDivElement>(null)
  const userMenuRef = useRef<HTMLDivElement>(null)
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const desktopSettingsRef = useRef<HTMLDivElement>(null)

  const tauri = isTauri()
  const rightOffset = !isMobile && assistantVisible ? '380px' : '0px'

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (shortcutsRef.current && !shortcutsRef.current.contains(target)) {
        setShowShortcuts(false)
      }
      if (userMenuRef.current && !userMenuRef.current.contains(target)) {
        setShowUserMenu(false)
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setShowExportMenu(false)
      }
      if (desktopSettingsRef.current && !desktopSettingsRef.current.contains(target)) {
        setShowDesktopSettings(false)
      }
    }
    if (showShortcuts || showUserMenu || showExportMenu || showDesktopSettings) {
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [showShortcuts, showUserMenu, showExportMenu, showDesktopSettings])

  const loadDesktopSettings = async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const info = await invoke('get_desktop_settings') as DesktopSettingsInfo
      setDesktopSettings(info)
      setVaultPathInput(info.vaultPath)
    } catch (err) {
      setDesktopFeedback({
        kind: 'err',
        text: getErrorMessage(err, 'Failed to load settings'),
      })
    }
  }

  const handleSaveApiKey = async () => {
    setSavingDesktop(true)
    setDesktopFeedback(null)
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const info = await invoke('set_api_key', { apiKey: apiKeyInput.trim() }) as DesktopSettingsInfo
      setDesktopSettings(info)
      setApiKeyInput('')
      setDesktopFeedback({
        kind: 'ok',
        text: info.hasApiKey ? 'API key updated.' : 'Cleared saved API key.',
      })
    } catch (err) {
      setDesktopFeedback({
        kind: 'err',
        text: getErrorMessage(err, 'Could not save API key'),
      })
    } finally {
      setSavingDesktop(false)
    }
  }

  const handleSaveVaultPath = async () => {
    if (!vaultPathInput.trim()) return
    setSavingDesktop(true)
    setDesktopFeedback(null)
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('set_vault_path', { path: vaultPathInput.trim() })
      await loadDesktopSettings()
      setDesktopFeedback({ kind: 'ok', text: 'Vault path updated.' })
    } catch (err) {
      setDesktopFeedback({
        kind: 'err',
        text: getErrorMessage(err, 'Could not update vault path'),
      })
    } finally {
      setSavingDesktop(false)
    }
  }

  const handleCopyTab = async () => {
    const ok = await onCopyTabMarkdown()
    if (ok) {
      setCopiedFeedback(true)
      setTimeout(() => {
        setCopiedFeedback(false)
        setShowExportMenu(false)
      }, 900)
    }
  }

  if (!visible) {
    return (
      <button
        className="focus-chrome"
        onClick={onToggleVisible}
        style={{
          position: 'fixed',
          top: '16px',
          right: !isMobile && assistantVisible ? '396px' : '16px',
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: 'var(--text-muted)',
          padding: '4px',
          zIndex: 50,
          transition: 'right 0.3s ease, color 0.2s, opacity 0.25s ease',
        }}
        onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-primary)')}
        onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}
        title="Show settings"
      >
        <EyeIcon />
      </button>
    )
  }

  return (
    <div
      className="focus-chrome"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: rightOffset,
        height: '48px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: isMobile ? '0 12px' : '0 20px',
        background: 'var(--bg-primary)',
        zIndex: 40,
        borderBottom: '1px solid transparent',
        fontFamily: "'Inter', sans-serif",
        fontSize: '13px',
        transition: 'right 0.3s ease, opacity 0.25s ease',
      }}
    >
      <div
        style={{
          color: 'var(--text-muted)',
          fontWeight: 400,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          marginRight: '12px',
        }}
      >
        {projectTitle}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '2px' : '4px', flexShrink: 0 }}>
        <span style={{ color: 'var(--text-muted)', marginRight: isMobile ? '4px' : '8px', fontSize: '12px', whiteSpace: 'nowrap' }}>
          {wordCount} {wordCount === 1 ? 'word' : 'words'}
        </span>

        <button
          onClick={onFocusToggle}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: focusMode ? 'var(--tab-coral)' : 'var(--text-muted)',
            padding: '6px',
            borderRadius: '6px',
            display: 'flex',
            alignItems: 'center',
            transition: 'all 0.2s',
          }}
          title={`Focus mode (${focusMode ? 'On' : 'Off'}) · Cmd+Shift+F`}
        >
          <FocusIcon />
        </button>

        {/* Export menu */}
        <div ref={exportMenuRef} style={{ position: 'relative' }}>
          <button
            onClick={() => setShowExportMenu(!showExportMenu)}
            style={{
              background: showExportMenu ? 'var(--code-bg)' : 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-muted)',
              padding: '6px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              transition: 'all 0.2s',
            }}
            title="Export as Markdown"
          >
            <ExportIcon />
          </button>

          {showExportMenu && (
            <div
              style={{
                position: 'absolute',
                top: '100%',
                right: 0,
                marginTop: '8px',
                background: 'var(--panel-bg)',
                border: '1px solid var(--border-color)',
                borderRadius: '10px',
                boxShadow: '0 4px 24px rgba(0,0,0,0.1)',
                padding: '6px',
                width: '220px',
                zIndex: 100,
                fontFamily: "'Inter', sans-serif",
                fontSize: '12px',
              }}
            >
              <button
                onClick={() => void handleCopyTab()}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: 'none',
                  cursor: 'pointer',
                  color: copiedFeedback ? 'var(--tab-sage)' : 'var(--text-primary)',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '12px',
                  fontWeight: 500,
                }}
              >
                {copiedFeedback ? 'Copied to clipboard!' : `Copy ${activeTabLabel} as Markdown`}
              </button>
              <button
                onClick={() => {
                  onDownloadMarkdown()
                  setShowExportMenu(false)
                }}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '8px 10px',
                  border: 'none',
                  borderRadius: '6px',
                  background: 'none',
                  cursor: 'pointer',
                  color: 'var(--text-primary)',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '12px',
                  fontWeight: 500,
                }}
              >
                Download note (.md)
              </button>
            </div>
          )}
        </div>

        <div ref={shortcutsRef} style={{ position: 'relative' }}>
          <button
            onClick={() => setShowShortcuts(!showShortcuts)}
            style={{
              background: showShortcuts ? 'var(--code-bg)' : 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-muted)',
              padding: '6px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              transition: 'all 0.2s',
            }}
            title="Shortcuts & formatting"
          >
            <HelpIcon />
          </button>

          {showShortcuts && (
            <div
              style={{
                position: 'absolute',
                top: '100%',
                right: 0,
                marginTop: '8px',
                background: 'var(--panel-bg)',
                border: '1px solid var(--border-color)',
                borderRadius: '10px',
                boxShadow: '0 4px 24px rgba(0,0,0,0.1)',
                padding: '16px 20px',
                width: 'min(340px, calc(100vw - 24px))',
                zIndex: 100,
                fontFamily: "'IBM Plex Mono', monospace",
                fontSize: '12px',
              }}
            >
              <div style={{ color: 'var(--text-muted)', fontSize: '10px', fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: '10px' }}>
                Shortcuts
              </div>
              {SHORTCUTS.map(s => (
                <div key={s.keys} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '3px 0', color: 'var(--text-secondary)' }}>
                  <code style={{ background: 'var(--code-bg)', padding: '1px 6px', borderRadius: '3px', fontSize: '11px', whiteSpace: 'nowrap' }}>{s.keys}</code>
                  <span style={{ textAlign: 'right' }}>{s.action}</span>
                </div>
              ))}

              <div style={{ color: 'var(--text-muted)', fontSize: '10px', fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', margin: '14px 0 10px' }}>
                Markdown
              </div>
              {MARKDOWN.map(m => (
                <div key={m.syntax} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', color: 'var(--text-secondary)' }}>
                  <code style={{ background: 'var(--code-bg)', padding: '1px 6px', borderRadius: '3px', fontSize: '11px' }}>{m.syntax}</code>
                  <span>{m.action}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Desktop Settings popover (Tauri only) */}
        {tauri && (
          <div ref={desktopSettingsRef} style={{ position: 'relative' }}>
            <button
              onClick={() => {
                const next = !showDesktopSettings
                setShowDesktopSettings(next)
                if (next) {
                  setDesktopFeedback(null)
                  void loadDesktopSettings()
                }
              }}
              style={{
                background: showDesktopSettings ? 'var(--code-bg)' : 'none',
                border: 'none',
                cursor: 'pointer',
                color: 'var(--text-muted)',
                padding: '6px',
                borderRadius: '6px',
                display: 'flex',
                alignItems: 'center',
                transition: 'all 0.2s',
              }}
              title="Desktop settings"
            >
              <SettingsIcon />
            </button>

            {showDesktopSettings && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  right: 0,
                  marginTop: '8px',
                  background: 'var(--panel-bg)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '10px',
                  boxShadow: '0 4px 24px rgba(0,0,0,0.12)',
                  padding: '14px 16px',
                  width: '320px',
                  zIndex: 100,
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: '13px', color: 'var(--text-primary)' }}>
                  Desktop Settings
                </div>

                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Anthropic API Key{' '}
                    {desktopSettings?.hasApiKey
                      ? `(${desktopSettings.apiKeySource}: ${desktopSettings.apiKeyPreview})`
                      : '(not configured)'}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="password"
                      value={apiKeyInput}
                      onChange={e => setApiKeyInput(e.target.value)}
                      placeholder="sk-ant-..."
                      style={{
                        flex: 1,
                        padding: '6px 8px',
                        border: '1px solid var(--border-color)',
                        borderRadius: '6px',
                        background: 'var(--bg-primary)',
                        color: 'var(--text-primary)',
                        fontSize: '12px',
                        fontFamily: "'IBM Plex Mono', monospace",
                        outline: 'none',
                      }}
                    />
                    <button
                      onClick={() => void handleSaveApiKey()}
                      disabled={savingDesktop}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '6px',
                        border: 'none',
                        background: 'var(--text-primary)',
                        color: 'var(--bg-primary)',
                        fontSize: '11px',
                        fontWeight: 500,
                        cursor: savingDesktop ? 'default' : 'pointer',
                      }}
                    >
                      Save
                    </button>
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Obsidian Vault Path {desktopSettings ? (desktopSettings.vaultExists ? '· found' : '· not found') : ''}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="text"
                      value={vaultPathInput}
                      onChange={e => setVaultPathInput(e.target.value)}
                      placeholder="/path/to/vault/Notes"
                      style={{
                        flex: 1,
                        padding: '6px 8px',
                        border: '1px solid var(--border-color)',
                        borderRadius: '6px',
                        background: 'var(--bg-primary)',
                        color: 'var(--text-primary)',
                        fontSize: '12px',
                        fontFamily: "'IBM Plex Mono', monospace",
                        outline: 'none',
                      }}
                    />
                    <button
                      onClick={() => void handleSaveVaultPath()}
                      disabled={savingDesktop}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '6px',
                        border: 'none',
                        background: 'var(--text-primary)',
                        color: 'var(--bg-primary)',
                        fontSize: '11px',
                        fontWeight: 500,
                        cursor: savingDesktop ? 'default' : 'pointer',
                      }}
                    >
                      Set
                    </button>
                  </div>
                </div>

                {desktopFeedback && (
                  <div style={{
                    fontSize: '11px',
                    color: desktopFeedback.kind === 'ok' ? 'var(--tab-sage)' : 'var(--tab-coral)',
                  }}>
                    {desktopFeedback.text}
                  </div>
                )}

                {updater && (
                  <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 500 }}>
                        App Updates
                      </span>
                      <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: "'IBM Plex Mono', monospace" }}>
                        v{updater.currentVersion || '0.2.0'}
                      </span>
                    </div>

                    {updater.status === 'checking' && (
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Checking for updates...</div>
                    )}
                    {updater.status === 'up-to-date' && (
                      <div style={{ fontSize: '11px', color: 'var(--tab-sage)' }}>You&apos;re up to date.</div>
                    )}
                    {updater.status === 'available' && (
                      <div style={{ fontSize: '11px', color: 'var(--tab-coral)' }}>
                        Pensieve v{updater.availableVersion} is available.
                      </div>
                    )}
                    {(updater.status === 'downloading' || updater.status === 'ready') && (
                      <div style={{ fontSize: '11px', color: 'var(--tab-amber)' }}>
                        {updater.status === 'ready' ? 'Restarting...' : `Downloading update (${updater.progress}%)...`}
                      </div>
                    )}
                    {updater.status === 'error' && updater.error && (
                      <div style={{ fontSize: '11px', color: 'var(--tab-coral)' }}>{updater.error}</div>
                    )}

                    {updater.status === 'available' ? (
                      <button
                        onClick={() => void updater.installUpdate()}
                        style={{
                          width: '100%',
                          padding: '7px 10px',
                          borderRadius: '6px',
                          border: 'none',
                          background: 'var(--tab-coral)',
                          color: '#fff',
                          fontSize: '11px',
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        Install v{updater.availableVersion} &amp; Restart
                      </button>
                    ) : (
                      <button
                        onClick={() => void updater.checkForUpdates(true)}
                        disabled={updater.status === 'checking' || updater.status === 'downloading' || updater.status === 'ready'}
                        style={{
                          width: '100%',
                          padding: '7px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border-color)',
                          background: 'none',
                          color: 'var(--text-secondary)',
                          fontSize: '11px',
                          fontWeight: 500,
                          cursor: updater.status === 'checking' ? 'default' : 'pointer',
                          opacity: updater.status === 'checking' ? 0.6 : 1,
                        }}
                      >
                        {updater.status === 'downloading' || updater.status === 'ready'
                          ? `Updating (${updater.progress}%)...`
                          : updater.status === 'checking'
                            ? 'Checking...'
                            : 'Check for updates'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* User / Auth button — hidden in native app */}
        {!tauri && (
          <div ref={userMenuRef} style={{ position: 'relative' }}>
            <button
              onClick={() => {
                if (user) {
                  setShowUserMenu(!showUserMenu)
                } else {
                  onSignIn()
                }
              }}
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                color: user ? 'var(--tab-sage)' : 'var(--text-muted)',
                padding: '6px',
                borderRadius: '6px',
                display: 'flex',
                alignItems: 'center',
                transition: 'all 0.2s',
              }}
              title={user ? user.email || 'Account' : 'Sign in'}
            >
              <UserIcon />
            </button>

            {showUserMenu && user && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  right: 0,
                  marginTop: '8px',
                  background: 'var(--panel-bg)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '10px',
                  boxShadow: '0 4px 24px rgba(0,0,0,0.1)',
                  padding: '12px 16px',
                  width: '220px',
                  zIndex: 100,
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '12px',
                }}
              >
                <div style={{
                  color: 'var(--text-secondary)',
                  fontSize: '11px',
                  marginBottom: '4px',
                }}>
                  Signed in as
                </div>
                <div style={{
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  fontWeight: 500,
                  marginBottom: '12px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {user.email}
                </div>
                <button
                  onClick={() => {
                    setShowUserMenu(false)
                    onSignOut()
                  }}
                  style={{
                    width: '100%',
                    padding: '8px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color)',
                    background: 'none',
                    cursor: 'pointer',
                    fontFamily: "'Inter', sans-serif",
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}

        <button
          onClick={onToggleVisible}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--text-muted)',
            padding: '6px',
            borderRadius: '6px',
            display: 'flex',
            alignItems: 'center',
            transition: 'all 0.2s',
          }}
          title="Hide settings"
        >
          <EyeOffIcon />
        </button>
      </div>
    </div>
  )
}
