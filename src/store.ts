import type { Project, TabData } from './types'
import { TAB_COLORS, TAB_COLLECT, TAB_THINK, TAB_WRITE } from './types'
import { upsertProject, deleteProjectFromDb } from './lib/db'

const STORAGE_KEY = 'pensieve-projects'
const ACTIVE_PROJECT_KEY = 'pensieve-active-project'

export function hasHtmlContent(html: string): boolean {
  if (!html) return false
  if (/<img\b/i.test(html)) return true
  return html.replace(/<[^>]*>/g, '').trim().length > 0
}

export function computeThinkHash(collectMarkdown: string, writeMarkdown: string): string {
  const collect = collectMarkdown.trim()
  const write = writeMarkdown.trim()
  if (!collect && !write) return ''

  const input = `${collect}\n---\n${write}`
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

// Migrate a project from 5-tab to 3-tab Collect/Think/Write structure
function migrate5TabProject(p: Project): Project {
  if (p.tabs.length <= 3) return p

  const draftContent = p.tabs[0]?.content || ''
  const sourceParts = [1, 2, 3]
    .map(i => p.tabs[i]?.content || '')
    .filter(c => hasHtmlContent(c))
  const sourcesContent = sourceParts.join('<hr>')
  const thinkContent = p.thinkContent ?? ''

  const tabMap: Record<number, number> = {
    0: TAB_WRITE,
    1: TAB_COLLECT,
    2: TAB_COLLECT,
    3: TAB_COLLECT,
    4: TAB_THINK,
  }
  const newActiveTab = tabMap[p.activeTab] ?? TAB_COLLECT

  return {
    ...p,
    thinkContent: thinkContent || undefined,
    tabs: [
      { color: 'amber', content: sourcesContent, hasContent: hasHtmlContent(sourcesContent) },
      { color: 'sage', content: thinkContent, hasContent: Boolean(thinkContent.trim()) },
      { color: 'coral', content: draftContent, hasContent: hasHtmlContent(draftContent) },
    ],
    activeTab: newActiveTab,
  }
}

// Migrate from old 3-tab (Draft/Sources/Mirror: coral/amber/sage)
// to new 3-tab (Collect/Think/Write: amber/sage/coral)
function migrateToCollectThinkWrite(p: Project): Project {
  if (p.tabs.length !== 3 || p.tabs[0]?.color !== 'coral') return p

  const oldDraft = p.tabs[0]
  const oldSources = p.tabs[1]
  const thinkContent = p.thinkContent ?? ''

  const tabMap: Record<number, number> = { 0: TAB_WRITE, 1: TAB_COLLECT, 2: TAB_THINK }
  const newActiveTab = tabMap[p.activeTab] ?? TAB_COLLECT

  const rawSources = oldSources?.content || ''
  const sourcesHasContent = hasHtmlContent(rawSources)
  const importPrefix = '<p><em>Imported from Sources</em></p><hr>'
  const collectContent = sourcesHasContent && !rawSources.startsWith(importPrefix)
    ? `${importPrefix}${rawSources}`
    : rawSources

  const draftContent = oldDraft?.content || ''

  return {
    ...p,
    thinkContent: thinkContent || undefined,
    tabs: [
      { color: 'amber', content: collectContent, hasContent: sourcesHasContent },
      { color: 'sage', content: thinkContent, hasContent: Boolean(thinkContent.trim()) },
      { color: 'coral', content: draftContent, hasContent: hasHtmlContent(draftContent) },
    ],
    activeTab: newActiveTab,
  }
}

export function migrateProject(p: Project): Project {
  const safeTabs = Array.isArray(p.tabs) ? p.tabs : []
  let result: Project = { ...p, tabs: safeTabs }

  if (result.tabs.length > 3) {
    result = migrate5TabProject(result)
  }
  if (result.tabs.length === 3 && result.tabs[0]?.color === 'coral') {
    result = migrateToCollectThinkWrite(result)
  }

  // Ensure exactly 3 tabs in Collect/Think/Write (amber/sage/coral) order
  const normalizedTabs: TabData[] = TAB_COLORS.map((color, i) => {
    const existing = result.tabs[i]
    const content = existing?.content || ''
    return {
      color,
      content,
      hasContent: i === TAB_THINK ? Boolean(content.trim()) : hasHtmlContent(content),
    }
  })

  // Reconcile thinkContent <-> tabs[TAB_THINK].content
  const existingThink = result.thinkContent?.trim()
    ? result.thinkContent
    : (normalizedTabs[TAB_THINK].content.trim() ? normalizedTabs[TAB_THINK].content : '')

  normalizedTabs[TAB_THINK] = {
    color: 'sage',
    content: existingThink,
    hasContent: Boolean(existingThink.trim()),
  }

  const clampedActiveTab = Math.max(0, Math.min(2, Number.isFinite(result.activeTab) ? result.activeTab : 0))

  return {
    ...result,
    tabs: normalizedTabs,
    activeTab: clampedActiveTab,
    thinkContent: existingThink || undefined,
  }
}

function createDefaultProject(): Project {
  return {
    id: crypto.randomUUID(),
    title: 'Untitled',
    tabs: TAB_COLORS.map((color) => ({
      color,
      content: '',
      hasContent: false,
    })),
    activeTab: TAB_COLLECT,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

export function createNewProject(): Project {
  return {
    id: crypto.randomUUID(),
    title: 'Untitled',
    tabs: TAB_COLORS.map((color) => ({
      color,
      content: '',
      hasContent: false,
    })),
    activeTab: TAB_COLLECT,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

export function loadProjects(): Project[] {
  try {
    const data = localStorage.getItem(STORAGE_KEY)
    if (data) {
      const projects = JSON.parse(data) as Project[]
      if (Array.isArray(projects) && projects.length > 0) {
        const migrated = projects.map(migrateProject)
        if (JSON.stringify(migrated) !== data) {
          saveProjects(migrated)
        }
        return migrated
      }
    }
  } catch { /* ignore */ }
  const defaultProject = createDefaultProject()
  saveProjects([defaultProject])
  return [defaultProject]
}

export function saveProjects(projects: Project[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(projects))
}

export function loadActiveProjectId(): string | null {
  return localStorage.getItem(ACTIVE_PROJECT_KEY)
}

export function saveActiveProjectId(id: string) {
  localStorage.setItem(ACTIVE_PROJECT_KEY, id)
}

// Per-project debounced Supabase sync
const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function syncProjectToSupabase(userId: string | undefined, project: Project) {
  if (!userId) return

  const existing = syncTimers.get(project.id)
  if (existing) clearTimeout(existing)

  const snapshot = project
  const timer = setTimeout(() => {
    syncTimers.delete(snapshot.id)
    upsertProject(userId, snapshot).catch(() => {
      // Silent fail — localStorage is the fallback
    })
  }, 2000)

  syncTimers.set(project.id, timer)
}

export function deleteProjectEverywhere(projectId: string, userId: string | undefined) {
  const pending = syncTimers.get(projectId)
  if (pending) {
    clearTimeout(pending)
    syncTimers.delete(projectId)
  }
  if (userId) {
    deleteProjectFromDb(projectId).catch(() => {})
  }
}

export function countWords(html: string): number {
  const div = document.createElement('div')
  div.innerHTML = html
  const text = div.textContent || div.innerText || ''
  const words = text.trim().split(/\s+/).filter(w => w.length > 0)
  return words.length
}

export interface HtmlToMarkdownOptions {
  omitDataUriImages?: boolean
}

export function htmlToMarkdown(html: string, options?: HtmlToMarkdownOptions): string {
  if (!html) return ''
  const div = document.createElement('div')
  div.innerHTML = html

  function processNode(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent || ''
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return ''

    const el = node as HTMLElement
    const tag = el.tagName.toLowerCase()
    const children = Array.from(el.childNodes).map(processNode).join('')

    switch (tag) {
      case 'h1': return `# ${children}\n\n`
      case 'h2': return `## ${children}\n\n`
      case 'h3': return `### ${children}\n\n`
      case 'p': return `${children}\n\n`
      case 'strong':
      case 'b':
        return `**${children}**`
      case 'em':
      case 'i':
        return `*${children}*`
      case 'code':
        if (el.parentElement?.tagName.toLowerCase() === 'pre') return children
        return `\`${children}\``
      case 'pre': return `\`\`\`\n${children}\n\`\`\`\n\n`
      case 'blockquote': return children.split('\n').filter(l => l.trim()).map(l => `> ${l}`).join('\n') + '\n\n'
      case 'ul': return children + '\n'
      case 'ol': {
        let idx = 0
        return Array.from(el.children).map(li => {
          idx++
          return `${idx}. ${processNode(li).replace(/^- /, '').trim()}`
        }).join('\n') + '\n\n'
      }
      case 'li': return `- ${children.trim()}\n`
      case 'a': {
        const href = el.getAttribute('href') || ''
        return `[${children}](${href})`
      }
      case 'img': {
        const src = el.getAttribute('src') || ''
        const alt = el.getAttribute('alt') || ''
        if (!src) return ''
        if (options?.omitDataUriImages && src.startsWith('data:')) {
          return alt ? `[Image: ${alt}]\n\n` : '[Image]\n\n'
        }
        return `![${alt}](${src})\n\n`
      }
      case 'hr': return '---\n\n'
      case 's':
      case 'del':
        return `~~${children}~~`
      case 'br': return '\n'
      default: return children
    }
  }

  return Array.from(div.childNodes).map(processNode).join('').trim()
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isSafeLinkUrl(url: string): boolean {
  const unescaped = url.replace(/&amp;/g, '&').trim().toLowerCase()
  return (
    unescaped.startsWith('https://') ||
    unescaped.startsWith('http://') ||
    unescaped.startsWith('mailto:')
  )
}

function formatInlineMarkdown(raw: string): string {
  const codePlaceholders: string[] = []
  let out = escapeHtml(raw)

  // Protect inline code spans from bold/italic/link transforms
  out = out.replace(/`([^`]+)`/g, (_match, code: string) => {
    const idx = codePlaceholders.length
    codePlaceholders.push(`<code>${code}</code>`)
    return `%%PENSIEVE_CODE_${idx}%%`
  })

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, href: string) => {
    if (!isSafeLinkUrl(href)) return label
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`
  })

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/~~([^~]+)~~/g, '<s>$1</s>')
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')

  out = out.replace(/%%PENSIEVE_CODE_(\d+)%%/g, (_match, idxStr: string) => {
    return codePlaceholders[Number(idxStr)] || ''
  })

  return out
}

export function markdownToHtml(markdown: string): string {
  if (!markdown || !markdown.trim()) return ''

  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const htmlParts: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(escapeHtml(lines[i]))
        i++
      }
      if (i < lines.length) i++
      htmlParts.push(`<pre><code>${codeLines.join('\n')}</code></pre>`)
      continue
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      htmlParts.push('<hr>')
      i++
      continue
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      htmlParts.push(`<h${level}>${formatInlineMarkdown(headingMatch[2])}</h${level}>`)
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      const quoteBody = quoteLines
        .filter(Boolean)
        .map(q => `<p>${formatInlineMarkdown(q)}</p>`)
        .join('')
      htmlParts.push(`<blockquote>${quoteBody || '<p></p>'}</blockquote>`)
      continue
    }

    // Unordered list
    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^(?:[-*•])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^(?:[-*•])\s+/, ''))
        i++
      }
      htmlParts.push(`<ul>${items.map(item => `<li><p>${formatInlineMarkdown(item)}</p></li>`).join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      htmlParts.push(`<ol>${items.map(item => `<li><p>${formatInlineMarkdown(item)}</p></li>`).join('')}</ol>`)
      continue
    }

    // Paragraph (consecutive plain lines until blank or block starter)
    const paraLines: string[] = [trimmed]
    i++
    while (i < lines.length) {
      const nextTrimmed = lines[i].trim()
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith('```') ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed) ||
        /^#{1,3}\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        /^(?:[-*•])\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed)
      ) {
        break
      }
      paraLines.push(nextTrimmed)
      i++
    }
    htmlParts.push(`<p>${paraLines.map(formatInlineMarkdown).join('<br>')}</p>`)
  }

  return htmlParts.join('')
}

export function exportProjectAsMarkdown(project: Project): string {
  const title = project.title?.trim() || 'Untitled'
  const sections: string[] = [`# ${title}`]

  const collectMd = htmlToMarkdown(project.tabs[TAB_COLLECT]?.content || '')
  if (collectMd.trim()) {
    sections.push(`## Collect\n\n${collectMd.trim()}`)
  }

  const thinkMd = (project.thinkContent ?? project.tabs[TAB_THINK]?.content ?? '').trim()
  if (thinkMd) {
    sections.push(`## Think\n\n${thinkMd}`)
  }

  const writeMd = htmlToMarkdown(project.tabs[TAB_WRITE]?.content || '')
  if (writeMd.trim()) {
    sections.push(`## Write\n\n${writeMd.trim()}`)
  }

  return sections.join('\n\n')
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const cleanName = (filename.trim() || 'Untitled')
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\s+/g, ' ')
  const finalName = cleanName.toLowerCase().endsWith('.md') ? cleanName : `${cleanName}.md`

  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = finalName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
