import 'dotenv/config'
import { createServer } from 'http'
import { writeFileSync, mkdirSync, existsSync } from 'fs'
import { basename, join, dirname } from 'path'
import { homedir } from 'os'
import { fileURLToPath } from 'url'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import {
  ASSISTANT_PROMPT,
  CHAT_MAX_TOKENS,
  COLLECT_EXTRACT_PROMPT,
  EXTRACT_MAX_TOKENS,
  THINK_MAX_TOKENS,
  THINK_PROMPT,
  buildChatMessages,
  buildExtractContext,
  buildThinkContext,
  extractAnthropicText,
  getHaikuModel,
  getSonnetModel,
  parseAnthropicError,
} from './api/_prompts.js'

// Load .env from project root (without overriding already-exported shell env vars)
const __dirname = dirname(fileURLToPath(import.meta.url))
config({ path: join(__dirname, '.env') })

const PORT = Number(process.env.PORT) || 3001
const VAULT_PATH = process.env.PENSIEVE_VAULT_PATH || join(homedir(), 'Documents', "Soumyo's awesome vault", 'Notes')

function getAnthropicApiKey() {
  return process.env.ANTHROPIC_API_KEY || ''
}

if (!getAnthropicApiKey()) {
  console.warn('WARNING: ANTHROPIC_API_KEY not found — AI endpoints will return 500 until configured')
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

async function callAnthropic({ model, maxTokens, system, messages, fallbackText }) {
  const apiKey = getAnthropicApiKey()
  if (!apiKey) {
    return { status: 500, body: { error: 'No API key configured' } }
  }

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system,
      messages,
    }),
  })

  if (!response.ok) {
    const message = await parseAnthropicError(response)
    return { status: response.status, body: { error: message } }
  }

  const data = await response.json()
  return { status: 200, body: { reply: extractAnthropicText(data, fallbackText) } }
}

const server = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') {
    res.writeHead(200)
    res.end()
    return
  }

  const pathname = (req.url || '/').split('?')[0]

  // Health check
  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      anthropicConfigured: Boolean(getAnthropicApiKey()),
      sonnetModel: getSonnetModel(),
      haikuModel: getHaikuModel(),
      vaultPath: VAULT_PATH,
    })
    return
  }

  // Subscription status parity
  if (req.method === 'GET' && pathname === '/api/subscription-status') {
    const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    const token = req.headers.authorization?.replace('Bearer ', '')

    if (supabaseUrl && serviceKey && token) {
      try {
        const supabase = createClient(supabaseUrl, serviceKey)
        const { data: { user }, error: authErr } = await supabase.auth.getUser(token)
        if (!authErr && user) {
          const { data: profile } = await supabase
            .from('profiles')
            .select('subscription_status')
            .eq('id', user.id)
            .single()
          sendJson(res, 200, { status: profile?.subscription_status || 'free' })
          return
        }
      } catch {
        // Fall through to free in local dev
      }
    }

    sendJson(res, 200, { status: 'free' })
    return
  }

  // Save to Obsidian vault (lazily creates vault folder only when invoked)
  if (req.method === 'POST' && pathname === '/api/save') {
    try {
      const body = await readBody(req)
      const { filename, content } = JSON.parse(body || '{}')
      if (!filename || typeof content !== 'string') {
        sendJson(res, 400, { ok: false, error: 'Missing filename or content' })
        return
      }

      if (!existsSync(VAULT_PATH)) {
        mkdirSync(VAULT_PATH, { recursive: true })
      }

      const safeName = basename(filename).replace(/[/\\?%*:|"<>]/g, '-')
      const filepath = join(VAULT_PATH, safeName)
      writeFileSync(filepath, content, 'utf-8')
      sendJson(res, 200, { ok: true, path: filepath })
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err) })
    }
    return
  }

  // Chat with Pensieve (Sonnet 5.5)
  if (req.method === 'POST' && pathname === '/api/chat') {
    try {
      const body = await readBody(req)
      const { messages, editorContent } = JSON.parse(body || '{}')
      const result = await callAnthropic({
        model: getSonnetModel(),
        maxTokens: CHAT_MAX_TOKENS,
        system: ASSISTANT_PROMPT,
        messages: buildChatMessages(messages, editorContent),
        fallbackText: 'No response.',
      })
      sendJson(res, result.status, result.body)
    } catch (err) {
      sendJson(res, 500, { error: String(err) })
    }
    return
  }

  // Think reflection (Sonnet 5.5)
  if (req.method === 'POST' && pathname === '/api/mirror') {
    try {
      const body = await readBody(req)
      const { draftContent, sourcesContent, projectTitle } = JSON.parse(body || '{}')
      const context = buildThinkContext(projectTitle, sourcesContent, draftContent)
      const result = await callAnthropic({
        model: getSonnetModel(),
        maxTokens: THINK_MAX_TOKENS,
        system: THINK_PROMPT,
        messages: [{ role: 'user', content: context }],
        fallbackText: 'Analysis unavailable.',
      })
      sendJson(res, result.status, result.body)
    } catch (err) {
      sendJson(res, 500, { error: String(err) })
    }
    return
  }

  // Collect extraction (Haiku 5.5)
  if (req.method === 'POST' && pathname === '/api/extract') {
    try {
      const body = await readBody(req)
      const { newContent, existingSources, draftContent } = JSON.parse(body || '{}')
      const context = buildExtractContext(newContent, existingSources, draftContent)
      const result = await callAnthropic({
        model: getHaikuModel(),
        maxTokens: EXTRACT_MAX_TOKENS,
        system: COLLECT_EXTRACT_PROMPT,
        messages: [{ role: 'user', content: context }],
        fallbackText: 'Extraction failed.',
      })
      sendJson(res, result.status, result.body)
    } catch (err) {
      sendJson(res, 500, { error: String(err) })
    }
    return
  }

  sendJson(res, 404, { error: 'Not found' })
})

server.listen(PORT, () => {
  console.log(`Pensieve local server running on http://localhost:${PORT}`)
  console.log(`Models: Sonnet=${getSonnetModel()} Haiku=${getHaikuModel()}`)
  console.log(`Vault path: ${VAULT_PATH}`)
  console.log(`Claude API: ${getAnthropicApiKey() ? 'configured' : 'NOT configured'}`)
})
