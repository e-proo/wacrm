/** TEST is pinned to exactly one Supabase project; never substring match hostnames. */
export function isOpenWATestProject(url = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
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
  if (isOpenWATestProject(url)) return true
  if (optIn !== 'on') return false
  try {
    const project = new URL(url ?? '')
    return project.origin === 'https://lsfrjqeqranzicjdupxt.supabase.co' &&
      !project.username && !project.password
  } catch {
    return false
  }
}
