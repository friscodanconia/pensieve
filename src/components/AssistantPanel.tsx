import { useState, useRef, useEffect, useCallback } from 'react'
import { PensieveLogo } from './Icons'
import PaywallGate from './PaywallGate'
import type { User } from '@supabase/supabase-js'
import type { SubscriptionStatus } from '../hooks/useSubscription'
import type { ChatMessage } from '../types'
import { getErrorMessage } from '../lib/errors'
import { getApiUrl } from '../lib/api'

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

async function tauriInvoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke(cmd, args)
}

interface AssistantPanelProps {
  visible: boolean
  onToggle: () => void
  editorContent: string
  projectId: string
  messages: ChatMessage[]
  onMessagesChange: (projectId: string, next: ChatMessage[]) => void
  isMobile: boolean
  user: User | null
  subscriptionStatus: SubscriptionStatus
  credits: number | null
  onSignIn: () => void
  onCreditUpdate?: (response: Response) => void
}

const STARTER_CHIPS = [
  'What am I missing?',
  'Where is the tension in this?',
  "What from Collect isn't in my draft?",
  'Where does my opening lose momentum?',
]

function isSafeHref(url: string): boolean {
  const normalized = url.trim().toLowerCase()
  return (
    normalized.startsWith('https://') ||
    normalized.startsWith('http://') ||
    normalized.startsWith('mailto:')
  )
}

function renderInlineMarkdown(text: string): React.ReactNode {
  const parts: React.ReactNode[] = []
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          style={{
            background: 'rgba(255,255,255,0.08)',
            padding: '1px 5px',
            borderRadius: '4px',
            fontSize: '0.9em',
            fontFamily: "'IBM Plex Mono', monospace",
          }}
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++} style={{ color: '#fff', fontWeight: 600 }}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      parts.push(<s key={key++} style={{ opacity: 0.7 }}>{token.slice(2, -2)}</s>)
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>)
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)
      if (linkMatch && isSafeHref(linkMatch[2])) {
        parts.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: '#f39c88', textDecoration: 'underline' }}
          >
            {linkMatch[1]}
          </a>
        )
      } else {
        parts.push(token)
      }
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }

  return parts.length > 0 ? parts : text
}

function renderAssistantMarkdown(content: string): React.ReactNode {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      i++
      continue
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push(
        <pre
          key={key++}
          style={{
            background: '#1e1b18',
            border: '1px solid #4a433c',
            borderRadius: '6px',
            padding: '8px 10px',
            margin: '6px 0',
            overflowX: 'auto',
            fontSize: '12px',
          }}
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      )
      continue
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (headingMatch) {
      blocks.push(
        <div key={key++} style={{ fontWeight: 600, color: '#fff', margin: '6px 0 4px' }}>
          {renderInlineMarkdown(headingMatch[2])}
        </div>
      )
      i++
      continue
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote
          key={key++}
          style={{
            borderLeft: '2px solid #d4955a',
            paddingLeft: '10px',
            margin: '6px 0',
            color: '#cfc2b4',
          }}
        >
          {quoteLines.map((q, idx) => (
            <div key={idx}>{renderInlineMarkdown(q)}</div>
          ))}
        </blockquote>
      )
      continue
    }

    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^(?:[-*•])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^(?:[-*•])\s+/, ''))
        i++
      }
      blocks.push(
        <ul key={key++} style={{ paddingLeft: '16px', margin: '4px 0', listStyleType: 'disc' }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: '3px' }}>
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ul>
      )
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      blocks.push(
        <ol key={key++} style={{ paddingLeft: '18px', margin: '4px 0', listStyleType: 'decimal' }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: '3px' }}>
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      )
      continue
    }

    const paraLines: string[] = [trimmed]
    i++
    while (i < lines.length) {
      const next = lines[i].trim()
      if (
        !next ||
        next.startsWith('```') ||
        /^#{1,3}\s+/.test(next) ||
        next.startsWith('>') ||
        /^(?:[-*•])\s+/.test(next) ||
        /^\d+\.\s+/.test(next)
      ) {
        break
      }
      paraLines.push(next)
      i++
    }
    blocks.push(
      <p key={key++} style={{ margin: blocks.length > 0 ? '6px 0 0' : '0' }}>
        {paraLines.map((line, idx) => (
          <span key={idx}>
            {idx > 0 && <br />}
            {renderInlineMarkdown(line)}
          </span>
        ))}
      </p>
    )
  }

  return blocks.length > 0 ? blocks : content
}

export default function AssistantPanel({
  visible,
  onToggle,
  editorContent,
  projectId,
  messages,
  onMessagesChange,
  isMobile,
  user,
  subscriptionStatus,
  credits,
  onSignIn,
  onCreditUpdate,
}: AssistantPanelProps) {
  const [input, setInput] = useState('')
  const [loadingByProject, setLoadingByProject] = useState<Record<string, boolean>>({})
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const tauri = isTauri()

  const loading = Boolean(loadingByProject[projectId])

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [input, visible])

  const sendMessage = useCallback(async (rawText: string) => {
    const trimmed = rawText.trim()
    const targetProjectId = projectId
    if (!trimmed || loadingByProject[targetProjectId]) return

    const userMsg: ChatMessage = { role: 'user', content: trimmed }
    const updatedMessages = [...messages, userMsg]
    onMessagesChange(targetProjectId, updatedMessages)
    setInput('')
    setLoadingByProject(prev => ({ ...prev, [targetProjectId]: true }))

    try {
      let reply: string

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

      const useBackendApi = !tauri || Boolean(accessToken)
      if (!useBackendApi) {
        reply = await tauriInvoke('chat_with_assistant', {
          messages: updatedMessages,
          editorContent,
        }) as string
      } else {
        const response = await fetch(getApiUrl('/api/chat'), {
          method: 'POST',
          headers,
          body: JSON.stringify({ messages: updatedMessages, editorContent }),
        })

        if (!response.ok) {
          const data = await response.json().catch(() => ({}))
          throw new Error(data.error || `API error: ${response.status}`)
        }

        onCreditUpdate?.(response)
        const data = await response.json()
        reply = data.reply
      }

      onMessagesChange(targetProjectId, [...updatedMessages, { role: 'assistant', content: reply }])
    } catch (err) {
      const errorMsg = getErrorMessage(err, 'Could not reach Pensieve.')
      onMessagesChange(targetProjectId, [...updatedMessages, { role: 'assistant', content: errorMsg }])
    } finally {
      setLoadingByProject(prev => ({ ...prev, [targetProjectId]: false }))
    }
  }, [projectId, loadingByProject, messages, onMessagesChange, tauri, editorContent, onCreditUpdate])

  const handleSend = () => {
    void sendMessage(input)
  }

  // Collapsed: small pill button, bottom-right
  if (!visible) {
    return (
      <button
        className="focus-chrome"
        onClick={onToggle}
        style={{
          position: 'fixed',
          bottom: '24px',
          right: '24px',
          height: '40px',
          borderRadius: '20px',
          background: '#2a2520',
          border: 'none',
          boxShadow: '0 2px 16px rgba(0,0,0,0.15)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '0 16px 0 12px',
          color: '#e8ddd0',
          fontFamily: "'Inter', sans-serif",
          fontSize: '12px',
          fontWeight: 500,
          transition: 'all 0.2s',
          zIndex: 50,
        }}
        title="Open writing assistant"
        onMouseEnter={e => {
          e.currentTarget.style.background = '#3a3530'
          e.currentTarget.style.boxShadow = '0 4px 20px rgba(0,0,0,0.2)'
        }}
        onMouseLeave={e => {
          e.currentTarget.style.background = '#2a2520'
          e.currentTarget.style.boxShadow = '0 2px 16px rgba(0,0,0,0.15)'
        }}
      >
        <PensieveLogo size={16} />
        <span>Assistant</span>
      </button>
    )
  }

  const chatUI = (
    <>
      {/* Messages */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        {messages.length === 0 ? (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 1,
            gap: '16px',
            padding: '24px 8px',
          }}>
            <div style={{
              color: '#9b8f82',
              fontSize: '13px',
              textAlign: 'center',
              lineHeight: 1.6,
              fontFamily: "'Inter', sans-serif",
            }}>
              Ask Pensieve to help you<br />think through your Collect notes, Think reflection, and Write draft.
            </div>
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: '8px',
              maxWidth: '320px',
            }}>
              {STARTER_CHIPS.map(chip => (
                <button
                  key={chip}
                  onClick={() => void sendMessage(chip)}
                  disabled={loading}
                  style={{
                    background: '#352f29',
                    border: '1px solid #4a423a',
                    borderRadius: '16px',
                    padding: '6px 12px',
                    color: '#e8ddd0',
                    fontFamily: "'Inter', sans-serif",
                    fontSize: '12px',
                    cursor: loading ? 'default' : 'pointer',
                    textAlign: 'left',
                    lineHeight: 1.3,
                  }}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, i) => (
            <div
              key={i}
              style={{
                alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '88%',
                padding: '9px 12px',
                borderRadius: msg.role === 'user' ? '12px 12px 2px 12px' : '12px 12px 12px 2px',
                background: msg.role === 'user' ? '#e8705a' : '#3a3530',
                color: msg.role === 'user' ? '#fff' : '#e8ddd0',
                fontSize: '13px',
                lineHeight: 1.55,
                wordBreak: 'break-word',
              }}
            >
              {msg.role === 'assistant' ? renderAssistantMarkdown(msg.content) : msg.content}
            </div>
          ))
        )}
        {loading && (
          <div
            style={{
              alignSelf: 'flex-start',
              maxWidth: '85%',
              padding: '8px 12px',
              borderRadius: '12px 12px 12px 2px',
              background: '#3a3530',
              color: '#9b8f82',
              fontSize: '13px',
              lineHeight: 1.5,
            }}
          >
            Thinking...
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div style={{
        padding: '12px 16px',
        borderTop: '1px solid #3a3530',
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: '8px' }}>
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSend()
              }
            }}
            placeholder="Ask Pensieve..."
            disabled={loading}
            style={{
              flex: 1,
              padding: '8px 12px',
              border: '1px solid #3a3530',
              borderRadius: '8px',
              background: '#1e1b18',
              color: '#e8ddd0',
              fontFamily: "'IBM Plex Mono', monospace",
              fontSize: '13px',
              lineHeight: 1.45,
              outline: 'none',
              resize: 'none',
              maxHeight: '140px',
              overflowY: 'auto',
              opacity: loading ? 0.6 : 1,
            }}
          />
          <button
            onClick={handleSend}
            disabled={loading || !input.trim()}
            style={{
              padding: '8px 14px',
              height: '36px',
              borderRadius: '8px',
              border: 'none',
              background: loading || !input.trim() ? '#4a4540' : '#e8705a',
              color: '#fff',
              fontFamily: "'IBM Plex Mono', monospace",
              fontSize: '12px',
              cursor: loading || !input.trim() ? 'default' : 'pointer',
              fontWeight: 500,
              transition: 'background 0.2s',
              flexShrink: 0,
            }}
          >
            Send
          </button>
        </div>
      </div>
    </>
  )

  return (
    <>
      {/* Mobile overlay backdrop */}
      {isMobile && (
        <div
          onClick={onToggle}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.35)',
            zIndex: 55,
          }}
        />
      )}

      {/* Expanded panel (desktop right sidebar or mobile overlay drawer) */}
      <div
        role="complementary"
        aria-label="Writing assistant"
        style={{
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          width: isMobile ? 'min(380px, 100vw)' : '380px',
          maxWidth: '100vw',
          background: '#2a2520',
          borderLeft: '1px solid #3a3530',
          boxShadow: '-4px 0 24px rgba(0,0,0,0.16)',
          display: 'flex',
          flexDirection: 'column',
          zIndex: isMobile ? 60 : 50,
          fontFamily: "'IBM Plex Mono', monospace",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 16px',
            borderBottom: '1px solid #3a3530',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#e8ddd0' }}>
            <PensieveLogo size={18} />
            <span style={{ fontSize: '14px', fontWeight: 500 }}>Pensieve</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {messages.length > 0 && (
              <button
                onClick={() => onMessagesChange(projectId, [])}
                disabled={loading}
                style={{
                  background: 'none',
                  border: '1px solid #4a423a',
                  borderRadius: '6px',
                  cursor: loading ? 'default' : 'pointer',
                  color: '#bfb4a6',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '11px',
                  padding: '3px 8px',
                  opacity: loading ? 0.5 : 1,
                }}
                title="Clear conversation"
              >
                Clear
              </button>
            )}
            <button
              onClick={onToggle}
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                color: '#8a7e72',
                fontSize: '20px',
                padding: '2px 6px',
                lineHeight: 1,
                borderRadius: '4px',
              }}
              title="Close assistant"
              onMouseEnter={e => e.currentTarget.style.color = '#e8ddd0'}
              onMouseLeave={e => e.currentTarget.style.color = '#8a7e72'}
            >
              ×
            </button>
          </div>
        </div>

        {tauri ? chatUI : (
          <PaywallGate
            user={user}
            subscriptionStatus={subscriptionStatus}
            credits={credits}
            onSignIn={onSignIn}
            theme="dark"
          >
            {chatUI}
          </PaywallGate>
        )}
      </div>
    </>
  )
}
