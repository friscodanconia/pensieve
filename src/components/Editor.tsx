import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Placeholder from '@tiptap/extension-placeholder'
import { Node as TiptapNode, mergeAttributes, type Editor as TiptapEditor } from '@tiptap/core'
import { useEffect, useCallback, useState, useRef } from 'react'

const ImageExtension = TiptapNode.create({
  name: 'image',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      title: { default: null },
    }
  },
  parseHTML() {
    return [{ tag: 'img[src]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes)]
  },
})

const TAB_PLACEHOLDERS = [
  'Drop in articles, notes, quotes, images, or fragments. Everything saves automatically.',
  '',
  'Start writing. Your material is in Collect. Your analysis is in Think.',
]

const editorPlaceholders = new WeakMap<TiptapEditor, string>()

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('Failed to read image'))
    reader.readAsDataURL(file)
  })
}

async function compressImageFile(file: File, maxDimension = 1200, quality = 0.82): Promise<string> {
  if (file.type === 'image/svg+xml' || file.type === 'image/gif') {
    return readFileAsDataUrl(file)
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('Image decode failed'))
      image.src = objectUrl
    })

    const { naturalWidth, naturalHeight } = img
    if (!naturalWidth || !naturalHeight) {
      return readFileAsDataUrl(file)
    }

    const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight))
    const targetWidth = Math.max(1, Math.round(naturalWidth * scale))
    const targetHeight = Math.max(1, Math.round(naturalHeight * scale))

    const canvas = document.createElement('canvas')
    canvas.width = targetWidth
    canvas.height = targetHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return readFileAsDataUrl(file)
    }

    ctx.drawImage(img, 0, 0, targetWidth, targetHeight)

    const webp = canvas.toDataURL('image/webp', quality)
    if (webp.startsWith('data:image/webp')) {
      return webp
    }
    return canvas.toDataURL('image/jpeg', quality)
  } catch {
    return readFileAsDataUrl(file)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function normalizeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) {
    return null
  }
  if (/^(?:https?:|mailto:|tel:|\/|#)/i.test(trimmed)) {
    return trimmed
  }
  return `https://${trimmed}`
}

interface EditorProps {
  content: string
  onChange: (html: string) => void
  tabIndex?: number
}

function ToolbarButton({ active, onClick, title, children }: {
  active?: boolean
  onClick: () => void
  title: string
  children: React.ReactNode
}) {
  return (
    <button
      onMouseDown={e => {
        e.preventDefault() // Prevent losing editor selection
        onClick()
      }}
      title={title}
      style={{
        background: active ? 'rgba(255,255,255,0.15)' : 'none',
        border: 'none',
        color: active ? '#fff' : '#ccc',
        cursor: 'pointer',
        padding: '4px 8px',
        borderRadius: '4px',
        fontSize: '13px',
        fontFamily: "'Inter', sans-serif",
        fontWeight: active ? 600 : 400,
        lineHeight: 1,
      }}
    >
      {children}
    </button>
  )
}

export default function Editor({ content, onChange, tabIndex = 0 }: EditorProps) {
  const [showLinkInput, setShowLinkInput] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkError, setLinkError] = useState('')
  const [hasExistingLink, setHasExistingLink] = useState(false)
  const [toolbarPos, setToolbarPos] = useState<{ top: number; left: number } | null>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: { HTMLAttributes: { class: 'code-block' } },
        horizontalRule: {},
      }),
      Link.configure({
        openOnClick: true,
        HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
      }),
      ImageExtension,
      Placeholder.configure({
        placeholder: ({ editor: ed }) =>
          editorPlaceholders.get(ed) ?? TAB_PLACEHOLDERS[tabIndex] ?? 'Start writing...',
      }),
    ],
    content,
    onUpdate: ({ editor: ed }) => {
      onChange(ed.getHTML())
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to } = ed.state.selection
      if (from === to) {
        setToolbarPos(null)
        return
      }
      const coords = ed.view.coordsAtPos(from)
      const editorRect = ed.view.dom.getBoundingClientRect()
      const toolbarWidth = toolbarRef.current?.offsetWidth || 290
      const maxLeft = Math.max(0, editorRect.width - toolbarWidth)
      const rawLeft = coords.left - editorRect.left
      const clampedLeft = Math.max(0, Math.min(rawLeft, maxLeft))
      const aboveTop = coords.top - editorRect.top - 44
      const clampedTop = aboveTop < -8 ? coords.bottom - editorRect.top + 8 : aboveTop

      setToolbarPos({
        top: clampedTop,
        left: clampedLeft,
      })
    },
    editorProps: {
      attributes: {
        class: 'tiptap',
        spellcheck: 'true',
      },
      handlePaste: (view, event) => {
        const items = event.clipboardData?.items
        if (!items) return false
        for (const item of items) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile()
            if (!file) return false
            event.preventDefault()
            void compressImageFile(file).then((src) => {
              if (!view.isDestroyed) {
                view.dispatch(view.state.tr.replaceSelectionWith(
                  view.state.schema.nodes.image.create({ src })
                ))
              }
            }).catch(() => {})
            return true
          }
        }
        return false
      },
      handleDrop: (view, event) => {
        const files = event.dataTransfer?.files
        if (!files || files.length === 0) return false
        const imageFile = Array.from(files).find(f => f.type.startsWith('image/'))
        if (!imageFile) return false

        event.preventDefault()
        const coordsPos = view.posAtCoords({ left: event.clientX, top: event.clientY })
        const fallbackPos = view.state.selection.from
        const insertPos = coordsPos?.pos ?? fallbackPos

        void compressImageFile(imageFile).then((src) => {
          if (!view.isDestroyed) {
            const clampedPos = Math.min(insertPos, view.state.doc.content.size)
            view.dispatch(view.state.tr.insert(
              clampedPos,
              view.state.schema.nodes.image.create({ src })
            ))
          }
        }).catch(() => {})
        return true
      },
    },
  })

  // Hide floating toolbar when clicking outside both toolbar and editor container
  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as globalThis.Node | null
      if (!target) return
      if (toolbarRef.current?.contains(target)) return
      if (containerRef.current?.contains(target)) return
      setToolbarPos(null)
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [])

  // Sync content when tab/note changes
  useEffect(() => {
    if (editor && editor.getHTML() !== content) {
      editor.commands.setContent(content, { emitUpdate: false })
    }
  }, [content, editor])

  // Update dynamic TipTap v3 Placeholder via WeakMap + meta transaction when tab changes
  useEffect(() => {
    if (!editor) return
    const nextPlaceholder = TAB_PLACEHOLDERS[tabIndex] || 'Start writing...'
    editorPlaceholders.set(editor, nextPlaceholder)
    editor.view.dispatch(editor.state.tr.setMeta('placeholderUpdate', true))
  }, [tabIndex, editor])

  const openLinkModal = useCallback(() => {
    if (!editor) return
    const previousUrl = (editor.getAttributes('link').href as string | undefined) || ''
    setLinkUrl(previousUrl)
    setHasExistingLink(Boolean(previousUrl) || editor.isActive('link'))
    setLinkError('')
    setShowLinkInput(true)
  }, [editor])

  // Cmd+K for links
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      openLinkModal()
    }
  }, [openLinkModal])

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  const applyLink = () => {
    if (!editor) return
    const normalized = normalizeLinkUrl(linkUrl)
    if (normalized === null) {
      setLinkError('Please enter a valid http(s) or mailto URL.')
      return
    }
    if (normalized === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run()
    }
    setShowLinkInput(false)
    setLinkUrl('')
    setLinkError('')
  }

  const removeLink = () => {
    if (!editor) return
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    setShowLinkInput(false)
    setLinkUrl('')
    setLinkError('')
  }

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      {/* Floating format toolbar */}
      {editor && toolbarPos && !editor.state.selection.empty && (
        <div
          ref={toolbarRef}
          style={{
            position: 'absolute',
            top: `${toolbarPos.top}px`,
            left: `${toolbarPos.left}px`,
            display: 'flex',
            gap: '2px',
            padding: '4px 6px',
            background: '#2a2520',
            borderRadius: '8px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
            zIndex: 30,
            animation: 'fadeIn 0.15s ease',
          }}
        >
          <ToolbarButton
            active={editor.isActive('bold')}
            onClick={() => editor.chain().focus().toggleBold().run()}
            title="Bold (Cmd+B)"
          >
            B
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive('italic')}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            title="Italic (Cmd+I)"
          >
            I
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive('strike')}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            title="Strikethrough"
          >
            S
          </ToolbarButton>
          <div style={{ width: '1px', background: '#444', margin: '2px 4px' }} />
          <ToolbarButton
            active={editor.isActive('heading', { level: 1 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            title="Heading 1"
          >
            H1
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive('heading', { level: 2 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            title="Heading 2"
          >
            H2
          </ToolbarButton>
          <div style={{ width: '1px', background: '#444', margin: '2px 4px' }} />
          <ToolbarButton
            active={editor.isActive('blockquote')}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            title="Quote"
          >
            &ldquo;
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive('code')}
            onClick={() => editor.chain().focus().toggleCode().run()}
            title="Code"
          >
            {'<>'}
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive('link')}
            onClick={openLinkModal}
            title="Link (Cmd+K)"
          >
            &#9741;
          </ToolbarButton>
        </div>
      )}

      <EditorContent editor={editor} />

      {showLinkInput && (
        <div className="link-input-overlay" onClick={() => setShowLinkInput(false)}>
          <div className="link-input-modal" onClick={e => e.stopPropagation()}>
            <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
              {hasExistingLink ? 'Edit Link' : 'Insert Link'}
            </div>
            <input
              type="url"
              value={linkUrl}
              onChange={e => {
                setLinkUrl(e.target.value)
                if (linkError) setLinkError('')
              }}
              placeholder="https://example.com"
              autoFocus
              onKeyDown={e => {
                if (e.key === 'Enter') applyLink()
                if (e.key === 'Escape') setShowLinkInput(false)
              }}
            />
            {linkError && (
              <div style={{ fontSize: '12px', color: 'var(--tab-coral)' }}>
                {linkError}
              </div>
            )}
            <div className="actions">
              {hasExistingLink && (
                <button className="danger" onClick={removeLink}>Remove link</button>
              )}
              <button onClick={() => setShowLinkInput(false)}>Cancel</button>
              <button className="primary" onClick={applyLink}>Apply</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
