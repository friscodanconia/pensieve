import { useState, useRef, useCallback } from 'react'
import type { User } from '@supabase/supabase-js'
import type { SubscriptionStatus } from '../hooks/useSubscription'
import { computeThinkHash } from '../store'
import PaywallGate from './PaywallGate'
import { getErrorMessage } from '../lib/errors'
import { getApiUrl } from '../lib/api'

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

async function tauriInvoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke(cmd, args)
}

interface MirrorViewProps {
  projectId: string
  draftMarkdown: string
  sourcesMarkdown: string
  projectTitle: string
  analysis: string
  lastUpdated: string | null
  sourceHash: string
  onAnalysisComplete: (projectId: string, result: string, timestamp: string, hash: string) => void
  user: User | null
  subscriptionStatus: SubscriptionStatus
  credits: number | null
  onSignIn: () => void
  onCreditUpdate?: (response: Response) => void
}

type ThinkStatus = 'idle' | 'analyzing' | 'done' | 'error'

interface ThinkSection {
  title: string | null
  lines: string[]
}

const KNOWN_SECTIONS = new Set([
  'PATTERNS',
  'TENSIONS',
  'SHAPE',
  'GAPS',
  'UNUSED MATERIAL',
  'UNUSED SOURCES',
  'ENERGY',
  'ESSENCE',
])

const pulseKeyframes = `
@keyframes mirror-pulse {
  0%, 100% { opacity: 0.3; }
  50% { opacity: 1; }
}
`

function renderInlineText(text: string): React.ReactNode {
  const parts: React.ReactNode[] = []
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          style={{
            background: 'var(--code-bg)',
            padding: '1px 5px',
            borderRadius: '4px',
            fontSize: '0.88em',
            fontFamily: "'IBM Plex Mono', monospace",
          }}
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>)
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }

  return parts.length > 0 ? parts : text
}

function parseThinkSections(analysis: string): ThinkSection[] {
  const sections: ThinkSection[] = []
  let current: ThinkSection | null = null

  const lines = analysis.replace(/\r\n/g, '\n').split('\n')

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      if (current && current.lines.length > 0 && current.lines[current.lines.length - 1] !== '') {
        current.lines.push('')
      }
      continue
    }

    // Strip optional markdown heading prefix and bold wrappers for header detection
    const stripped = trimmed
      .replace(/^#{1,6}\s*/, '')
      .replace(/^\*\*([^*]+)\*\*(.*)$/, '$1$2')
      .trim()

    let detectedTitle: string | null = null
    let inlineRemainder = ''

    const colonIdx = stripped.indexOf(':')
    if (colonIdx > 0) {
      const rawCandidate = stripped.slice(0, colonIdx).replace(/\*/g, '').trim()
      const upperCandidate = rawCandidate.toUpperCase()
      if (KNOWN_SECTIONS.has(upperCandidate) || /^[A-Z][A-Z\s]{2,24}$/.test(rawCandidate)) {
        detectedTitle = upperCandidate
        inlineRemainder = stripped.slice(colonIdx + 1).replace(/^\*\*\s*/, '').trim()
      }
    } else {
      const rawCandidate = stripped.replace(/\*/g, '').trim()
      const upperCandidate = rawCandidate.toUpperCase()
      if (KNOWN_SECTIONS.has(upperCandidate) || /^[A-Z][A-Z\s]{2,24}$/.test(rawCandidate)) {
        detectedTitle = upperCandidate
      }
    }

    if (detectedTitle) {
      current = { title: detectedTitle, lines: [] }
      if (inlineRemainder) {
        current.lines.push(inlineRemainder)
      }
      sections.push(current)
      continue
    }

    if (!current) {
      current = { title: null, lines: [] }
      sections.push(current)
    }
    current.lines.push(trimmed)
  }

  return sections
}

export default function MirrorView({
  projectId,
  draftMarkdown,
  sourcesMarkdown,
  projectTitle,
  analysis,
  lastUpdated,
  sourceHash,
  onAnalysisComplete,
  user,
  subscriptionStatus,
  credits,
  onSignIn,
  onCreditUpdate,
}: MirrorViewProps) {
  const [statusByProject, setStatusByProject] = useState<Record<string, ThinkStatus>>({})
  const [errorByProject, setErrorByProject] = useState<Record<string, string>>({})
  const genByProjectRef = useRef<Map<string, number>>(new Map())

  const status: ThinkStatus = statusByProject[projectId] || (analysis ? 'done' : 'idle')
  const errorMsg = errorByProject[projectId] || ''
  const hasContent = Boolean(draftMarkdown.trim() || sourcesMarkdown.trim())
  const currentHash = computeThinkHash(sourcesMarkdown, draftMarkdown)
  const isStale = Boolean(analysis && sourceHash && currentHash && sourceHash !== currentHash)

  const runAnalysis = useCallback(async () => {
    const targetProjectId = projectId
    const targetWrite = draftMarkdown
    const targetCollect = sourcesMarkdown
    const targetTitle = projectTitle

    if (!targetWrite.trim() && !targetCollect.trim()) return

    const targetHash = computeThinkHash(targetCollect, targetWrite)
    const gen = (genByProjectRef.current.get(targetProjectId) || 0) + 1
    genByProjectRef.current.set(targetProjectId, gen)

    setStatusByProject(prev => ({ ...prev, [targetProjectId]: 'analyzing' }))
    setErrorByProject(prev => {
      const next = { ...prev }
      delete next[targetProjectId]
      return next
    })

    try {
      let result: string

      let accessToken: string | undefined
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      try {
        const { supabase, isSupabaseConfigured } = await import('../lib/supabase')
        if (isSupabaseConfigured()) {
          const { data: { session } } = await supabase.auth.getSession()
          accessToken = session?.access_token
          if (accessToken) {
            headers['Authorization'] = `Bearer ${accessToken}`
          }
        }
      } catch { /* no auth available */ }

      const useBackendApi = !isTauri() || Boolean(accessToken)
      if (!useBackendApi) {
        result = await tauriInvoke('analyze_mirror', {
          draftContent: targetWrite,
          sourcesContent: targetCollect,
          projectTitle: targetTitle,
        }) as string
      } else {
        const response = await fetch(getApiUrl('/api/mirror'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            draftContent: targetWrite,
            sourcesContent: targetCollect,
            projectTitle: targetTitle,
          }),
        })
        if (!response.ok) {
          const errData = await response.json().catch(() => ({}))
          throw new Error(errData.error || `API error (${response.status})`)
        }
        onCreditUpdate?.(response)
        const data = await response.json()
        result = data.reply
      }

      if (gen !== genByProjectRef.current.get(targetProjectId)) return

      const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      onAnalysisComplete(targetProjectId, result, timestamp, targetHash)
      setStatusByProject(prev => ({ ...prev, [targetProjectId]: 'done' }))
    } catch (err) {
      if (gen !== genByProjectRef.current.get(targetProjectId)) return
      const message = getErrorMessage(err, 'Reflection failed. Please try again.')
      setErrorByProject(prev => ({ ...prev, [targetProjectId]: message }))
      setStatusByProject(prev => ({ ...prev, [targetProjectId]: 'error' }))
    }
  }, [projectId, draftMarkdown, sourcesMarkdown, projectTitle, onAnalysisComplete, onCreditUpdate])

  let body: React.ReactNode

  if (!hasContent) {
    body = (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '40vh',
        color: 'var(--text-muted)',
        fontFamily: "'Inter', sans-serif",
        textAlign: 'center',
        gap: '16px',
      }}>
        <div style={{ fontSize: '36px', opacity: 0.3 }}>&#9671;</div>
        <div style={{ fontSize: '14px', maxWidth: '360px', lineHeight: 1.7 }}>
          Nothing to analyze yet.
          <br />
          Add material in <strong style={{ color: 'var(--text-secondary)' }}>Collect</strong> or start drafting in{' '}
          <strong style={{ color: 'var(--text-secondary)' }}>Write</strong>. Think reads your notes and surfaces patterns you might miss.
        </div>
      </div>
    )
  } else if (status === 'analyzing' && !analysis) {
    body = (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '40vh',
        textAlign: 'center',
        fontFamily: "'Inter', sans-serif",
        gap: '20px',
      }}>
        <style>{pulseKeyframes}</style>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {[0, 1, 2].map(i => (
            <div key={i} style={{
              width: '8px', height: '8px', borderRadius: '50%',
              background: 'var(--tab-sage)',
              animation: 'mirror-pulse 1.4s ease-in-out infinite',
              animationDelay: `${i * 0.2}s`,
            }} />
          ))}
        </div>
        <div style={{ fontSize: '15px', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
          Reading your material and writing
        </div>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          This takes a few seconds
        </div>
      </div>
    )
  } else if (!analysis) {
    body = (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '40vh',
        textAlign: 'center',
        fontFamily: "'Inter', sans-serif",
        gap: '16px',
      }}>
        <div style={{ fontSize: '32px', color: 'var(--tab-sage)', opacity: 0.7 }}>&#9671;</div>
        <div style={{ fontSize: '15px', fontWeight: 500, color: 'var(--text-primary)' }}>
          Ready to reflect on your notes
        </div>
        <div style={{ fontSize: '13px', color: 'var(--text-secondary)', maxWidth: '360px', lineHeight: 1.6 }}>
          Think reads your Collect material and Write draft on demand, without spending credits automatically.
        </div>
        {status === 'error' && errorMsg && (
          <div style={{
            padding: '8px 14px',
            borderRadius: '8px',
            background: 'var(--tab-coral-light)',
            color: 'var(--tab-coral)',
            fontSize: '12px',
            maxWidth: '380px',
          }}>
            {errorMsg}
          </div>
        )}
        <button
          onClick={runAnalysis}
          style={{
            marginTop: '4px',
            padding: '10px 22px',
            borderRadius: '8px',
            border: 'none',
            background: 'var(--text-primary)',
            color: 'var(--bg-primary)',
            fontFamily: "'Inter', sans-serif",
            fontSize: '13px',
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          Generate Reflection
        </button>
      </div>
    )
  } else {
    const sections = parseThinkSections(analysis)

    body = (
      <div style={{
        fontFamily: "'IBM Plex Mono', monospace",
        fontSize: '16px',
        lineHeight: 1.75,
        color: 'var(--text-primary)',
      }}>
        {/* Status bar */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          marginBottom: '28px',
          fontSize: '11px',
          color: 'var(--text-muted)',
          fontFamily: "'Inter', sans-serif",
        }}>
          {status === 'analyzing' && (
            <>
              <style>{pulseKeyframes}</style>
              <div style={{ display: 'flex', gap: '4px' }}>
                {[0, 1, 2].map(i => (
                  <div key={i} style={{
                    width: '5px', height: '5px', borderRadius: '50%',
                    background: 'var(--tab-sage)',
                    animation: 'mirror-pulse 1.4s ease-in-out infinite',
                    animationDelay: `${i * 0.2}s`,
                  }} />
                ))}
              </div>
              <span>Updating</span>
            </>
          )}
          {status !== 'analyzing' && lastUpdated && <span>Updated {lastUpdated}</span>}
          {status === 'error' && (
            <span style={{ color: 'var(--tab-coral)' }}>
              {errorMsg || 'Analysis failed'}
            </span>
          )}
          {isStale && status !== 'analyzing' && (
            <span style={{
              background: 'var(--tab-amber-light)',
              color: '#8f5922',
              padding: '2px 8px',
              borderRadius: '999px',
              fontSize: '11px',
              fontWeight: 500,
            }}>
              Notes changed since last reflection
            </span>
          )}
          <button
            onClick={runAnalysis}
            disabled={status === 'analyzing'}
            style={{
              background: isStale ? 'var(--text-primary)' : 'none',
              border: isStale ? '1px solid var(--text-primary)' : '1px solid var(--border-color)',
              borderRadius: '6px',
              padding: '3px 10px',
              cursor: status === 'analyzing' ? 'default' : 'pointer',
              fontSize: '11px',
              fontWeight: isStale ? 500 : 400,
              color: isStale ? 'var(--bg-primary)' : 'var(--text-secondary)',
              fontFamily: "'Inter', sans-serif",
              opacity: status === 'analyzing' ? 0.4 : 1,
            }}
          >
            Refresh
          </button>
        </div>

        {/* Rendered sections */}
        <div>
          {sections.map((section, secIdx) => {
            const isEssence = section.title === 'ESSENCE'
            const cleanLines = section.lines.filter((line, idx, arr) => {
              if (line !== '') return true
              return idx > 0 && idx < arr.length - 1
            })

            if (isEssence) {
              return (
                <div key={secIdx}>
                  <div style={{
                    width: '40px',
                    height: '1px',
                    background: 'var(--border-color)',
                    margin: '36px 0 24px',
                  }} />
                  {cleanLines.map((line, lineIdx) => (
                    line ? (
                      <div key={lineIdx} style={{
                        color: 'var(--text-primary)',
                        fontStyle: 'italic',
                        marginTop: lineIdx > 0 ? '8px' : '0',
                        lineHeight: 1.75,
                      }}>
                        {renderInlineText(line)}
                      </div>
                    ) : <div key={lineIdx} style={{ height: '8px' }} />
                  ))}
                </div>
              )
            }

            return (
              <div key={secIdx} style={{ marginTop: secIdx > 0 ? '28px' : '0' }}>
                {section.title && (
                  <div style={{
                    fontSize: '12px',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    color: 'var(--text-primary)',
                    fontFamily: "'Inter', sans-serif",
                    marginBottom: '6px',
                  }}>
                    {section.title}
                  </div>
                )}
                {cleanLines.map((line, lineIdx) => {
                  if (!line) return <div key={lineIdx} style={{ height: '8px' }} />
                  if (/^(?:•|-|\*)\s+/.test(line) || line.startsWith('•') || line.startsWith('-')) {
                    const bulletText = line.replace(/^(?:•|-|\*)\s*/, '')
                    return (
                      <div key={lineIdx} style={{
                        display: 'flex',
                        gap: '10px',
                        paddingLeft: '8px',
                        color: 'var(--text-secondary)',
                        marginTop: '6px',
                      }}>
                        <span style={{ color: 'var(--tab-sage)', flexShrink: 0 }}>&bull;</span>
                        <span>{renderInlineText(bulletText)}</span>
                      </div>
                    )
                  }
                  return (
                    <div key={lineIdx} style={{
                      color: 'var(--text-secondary)',
                      marginTop: '4px',
                    }}>
                      {renderInlineText(line)}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  if (isTauri()) {
    return <>{body}</>
  }

  return (
    <PaywallGate
      user={user}
      subscriptionStatus={subscriptionStatus}
      credits={credits}
      onSignIn={onSignIn}
      theme="light"
    >
      {body}
    </PaywallGate>
  )
}
