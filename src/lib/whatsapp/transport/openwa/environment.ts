import { validateOpenWAWebhookUrl } from './client'
import { WhatsAppTransportError } from '../types'

/** Legacy TEST. Keep this distinct from the TEST1 runtime profile. */
export function isLegacyOpenWATestProject(url = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
  try {
    const parsed = new URL(url ?? '')
    return parsed.protocol === 'https:' &&
      parsed.hostname === 'pqirsnfupofhulmewakq.supabase.co' &&
      (parsed.port === '' || parsed.port === '443')
  } catch {
    return false
  }
}

/** Only existing-session gateway settings, not Pilot, webhooks, or delivery. */
export function canRotateOpenWAGateway(
  url = process.env.NEXT_PUBLIC_SUPABASE_URL,
  optIn = process.env.WACRM_TEST1_OPENWA_GATEWAY_EDIT,
): boolean {
  if (isLegacyOpenWATestProject(url)) return true
  return optIn === 'on' && isOpenWATest1Project(url)
}

export function isOpenWATest1Project(url = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
  try {
    const project = new URL(url ?? '')
    return project.origin === 'https://lsfrjqeqranzicjdupxt.supabase.co' &&
      !project.username && !project.password
  } catch {
    return false
  }
}

// The standard test features keep their individual flags. TEST1 never makes
// an unknown project or a tunnel hostname count as a test database.
export function isOpenWATestProject(
  url = process.env.NEXT_PUBLIC_SUPABASE_URL,
  test1Runtime = process.env.WACRM_TEST1_RUNTIME,
): boolean {
  return isLegacyOpenWATestProject(url) || (test1Runtime === 'on' && isOpenWATest1Project(url))
}

export function testWorkerInvocationAllowed(env = process.env): boolean {
  return !isOpenWATest1Project(env.NEXT_PUBLIC_SUPABASE_URL) ||
    env.WACRM_TEST_WORKERS_ACK === 'I_ACCEPT_TEST_WHATSAPP_SENDS'
}

// TEST1 must never fall back to the copied TEST callback.
export function getTest1OpenWAWebhookUrl(): string | null {
  if (!isOpenWATest1Project() || !canRotateOpenWAGateway()) return null
  try {
    return validateOpenWAWebhookUrl(process.env.WACRM_TEST1_OPENWA_WEBHOOK_URL?.trim() ?? '').href
  } catch {
    return null
  }
}


export function canEditTest1OpenWAWebhook(): boolean {
  return isOpenWATest1Project() && canRotateOpenWAGateway()
}

/** A manual TEST1 retarget may use the pinned URL or a Cloudflare Quick Tunnel. */
export function resolveTest1OpenWAWebhookDestination(value: string): URL {
  const url = validateOpenWAWebhookUrl(value)
  if (url.href !== getTest1OpenWAWebhookUrl() &&
    (url.port !== '' || !/^[a-z0-9-]+\.trycloudflare\.com$/.test(url.hostname))) {
    throw new WhatsAppTransportError('invalid_request',
      'Enter the configured TEST1 webhook or a public trycloudflare.com Quick Tunnel webhook')
  }
  return url
}
