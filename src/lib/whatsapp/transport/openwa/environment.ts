import { validateOpenWAWebhookUrl } from './client'
import { WhatsAppTransportError } from '../types'

import { isLegacyTestSupabaseUrl, isTestSupabaseUrl, TEST_WORKERS_ACK } from '../../../../../scripts/test-environment.mjs'

export function isLegacyOpenWATestProject(url = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
  return isLegacyTestSupabaseUrl(url)
}

export function isOpenWATestProject(
  url = process.env.NEXT_PUBLIC_SUPABASE_URL,
  allowedUrls = process.env.WACRM_TEST_SUPABASE_URLS,
): boolean {
  return isTestSupabaseUrl(url, allowedUrls)
}

// Legacy rollout defaults are retained only for the original test environment.
export function isAdditionalOpenWATestProject(url = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
  return isOpenWATestProject(url ?? '') && !isLegacyOpenWATestProject(url ?? '')
}

/** Existing-session settings only; does not authorize delivery. */
export function canRotateOpenWAGateway(
  url = process.env.NEXT_PUBLIC_SUPABASE_URL,
  optIn = process.env.WACRM_TEST_OPENWA_GATEWAY_EDIT,
): boolean {
  return isLegacyOpenWATestProject(url) || (optIn === 'on' && isOpenWATestProject(url))
}

export function testWorkerInvocationAllowed(env: Record<string, string | undefined> = process.env): boolean {
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  return isTestSupabaseUrl(url, env.WACRM_TEST_SUPABASE_URLS) &&
    (isLegacyTestSupabaseUrl(url) || env.WACRM_TEST_WORKERS_ACK === TEST_WORKERS_ACK)
}

// Never fall back to a callback copied from another project.
export function getTestOpenWAWebhookUrl(): string | null {
  if (!canEditReviewedTestOpenWAWebhook()) return null
  try {
    return validateOpenWAWebhookUrl(process.env.WACRM_TEST_OPENWA_WEBHOOK_URL?.trim() ?? '').href
  } catch {
    return null
  }
}


export function canEditReviewedTestOpenWAWebhook(): boolean {
  return isOpenWATestProject() && process.env.WACRM_TEST_OPENWA_GATEWAY_EDIT === 'on'
}

/** A manual TEST retarget may use the pinned URL or a Cloudflare Quick Tunnel. */
export function resolveTestOpenWAWebhookDestination(value: string): URL {
  const url = validateOpenWAWebhookUrl(value)
  if (url.href !== getTestOpenWAWebhookUrl() &&
    (url.port !== '' || !/^[a-z0-9-]+\.trycloudflare\.com$/.test(url.hostname))) {
    throw new WhatsAppTransportError('invalid_request',
      'Enter the configured TEST webhook or a public trycloudflare.com Quick Tunnel webhook')
  }
  return url
}
