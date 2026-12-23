import { useState } from 'react'
import type { User } from '@supabase/supabase-js'
import type { SubscriptionStatus } from '../hooks/useSubscription'
import { isSupabaseConfigured } from '../lib/supabase'
import { getApiUrl } from '../lib/api'

interface PaywallGateProps {
  user: User | null
  subscriptionStatus: SubscriptionStatus
  credits: number | null
  onSignIn: () => void
  theme?: 'light' | 'dark'
  children: React.ReactNode
}

export default function PaywallGate({
  user,
  subscriptionStatus,
  credits,
  onSignIn,
  theme = 'light',
  children,
}: PaywallGateProps) {
  const [upgrading, setUpgrading] = useState(false)

  // Local dev / unconfigured Supabase: bypass paywall completely
  if (!isSupabaseConfigured()) {
    return <>{children}</>
  }

  // Subscriber: unlimited access
  if (user && subscriptionStatus === 'active') {
    return <>{children}</>
  }

  // Signed in with credits remaining: allow access
  if (user && credits !== null && credits > 0) {
    return <>{children}</>
  }

  const isDark = theme === 'dark'
  const titleColor = isDark ? '#f5efe6' : 'var(--text-primary)'
  const bodyColor = isDark ? '#bfb4a6' : 'var(--text-secondary)'
  const buttonBg = isDark ? '#e8705a' : 'var(--text-primary)'
  const buttonColor = isDark ? '#ffffff' : 'var(--bg-primary)'
  const disabledBg = isDark ? '#4a4540' : 'var(--text-muted)'

  // Not signed in
  if (!user) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        minHeight: isDark ? undefined : '40vh',
        padding: '32px',
        textAlign: 'center',
        fontFamily: "'Inter', sans-serif",
      }}>
        <h3 style={{ fontSize: '16px', fontWeight: 600, marginBottom: '8px', color: titleColor }}>
          Sign in to Pensieve
        </h3>
        <p style={{ fontSize: '13px', color: bodyColor, marginBottom: '20px', maxWidth: '260px', lineHeight: 1.5 }}>
          Sign in to use the AI writing assistant, Think reflections, and Collect extraction. You get 20 free credits to start.
        </p>
        <button
          onClick={onSignIn}
          style={{
            padding: '10px 24px',
            borderRadius: '8px',
            border: 'none',
            background: buttonBg,
            color: buttonColor,
            fontFamily: "'Inter', sans-serif",
            fontSize: '13px',
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          Sign in
        </button>
      </div>
    )
  }

  // Signed in, no credits, no subscription
  const handleUpgrade = async () => {
    setUpgrading(true)
    try {
      const { supabase } = await import('../lib/supabase')
      const { data: { session } } = await supabase.auth.getSession()

      const response = await fetch(getApiUrl('/api/create-checkout'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token}`,
        },
      })

      const data = await response.json()
      if (data.url) {
        window.location.href = data.url
      }
    } catch {
      // Checkout failed silently
    } finally {
      setUpgrading(false)
    }
  }

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      height: '100%',
      minHeight: isDark ? undefined : '40vh',
      padding: '32px',
      textAlign: 'center',
      fontFamily: "'Inter', sans-serif",
    }}>
      <h3 style={{ fontSize: '16px', fontWeight: 600, marginBottom: '8px', color: titleColor }}>
        Credits used up
      </h3>
      <p style={{ fontSize: '13px', color: bodyColor, marginBottom: '8px', maxWidth: '280px', lineHeight: 1.5 }}>
        Subscribe to Pensieve Pro for unlimited access to the AI assistant, Think reflections, and Collect extraction.
      </p>
      <p style={{ fontSize: '14px', fontWeight: 600, color: titleColor, marginBottom: '20px' }}>
        $8/month or $48/year
      </p>
      <button
        onClick={handleUpgrade}
        disabled={upgrading}
        style={{
          padding: '10px 24px',
          borderRadius: '8px',
          border: 'none',
          background: upgrading ? disabledBg : buttonBg,
          color: buttonColor,
          fontFamily: "'Inter', sans-serif",
          fontSize: '13px',
          fontWeight: 500,
          cursor: upgrading ? 'default' : 'pointer',
        }}
      >
        {upgrading ? 'Redirecting...' : 'Subscribe'}
      </button>
    </div>
  )
}
