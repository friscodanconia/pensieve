import { createClient } from '@supabase/supabase-js'
import {
  ASSISTANT_PROMPT,
  CHAT_MAX_TOKENS,
  buildChatMessages,
  extractAnthropicText,
  getSonnetModel,
  parseAnthropicError,
} from './_prompts.js'

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') {
    return res.status(200).end()
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
  if (!ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'No API key configured' })
  }

  // Verify auth + credits or subscription
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
  const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL

  if (SUPABASE_SERVICE_ROLE_KEY && SUPABASE_URL) {
    const token = req.headers.authorization?.replace('Bearer ', '')
    if (!token) {
      return res.status(401).json({ error: 'Sign in required' })
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    const { data: { user }, error: authErr } = await supabase.auth.getUser(token)
    if (authErr || !user) {
      return res.status(401).json({ error: 'Invalid token' })
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('subscription_status, credits')
      .eq('id', user.id)
      .single()

    if (profile?.subscription_status === 'active') {
      // Subscriber: unlimited, no credit deduction
    } else if (profile?.credits > 0) {
      const { data: remaining } = await supabase.rpc('use_credit', { user_id: user.id })
      res.setHeader('X-Credits-Remaining', String(remaining))
    } else {
      return res.status(403).json({ error: 'No credits remaining', credits: 0 })
    }
  }

  try {
    const { messages, editorContent } = req.body || {}
    const claudeMessages = buildChatMessages(messages, editorContent)

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: getSonnetModel(),
        max_tokens: CHAT_MAX_TOKENS,
        system: ASSISTANT_PROMPT,
        messages: claudeMessages,
      }),
    })

    if (!response.ok) {
      const message = await parseAnthropicError(response)
      return res.status(response.status).json({ error: message })
    }

    const data = await response.json()
    const reply = extractAnthropicText(data, 'No response.')

    return res.status(200).json({ reply })
  } catch (err) {
    return res.status(500).json({ error: String(err) })
  }
}
