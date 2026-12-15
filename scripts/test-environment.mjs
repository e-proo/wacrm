// Shared by the application, development runner, and the optional scheduler.
// Registration is deployment configuration, not a feature flag.
export const LEGACY_TEST_SUPABASE_URL = 'https://pqirsnfupofhulmewakq.supabase.co'
const BUILTIN_TEST_ORIGINS = new Set([
  LEGACY_TEST_SUPABASE_URL,
  'https://lsfrjqeqranzicjdupxt.supabase.co',
])
export const TEST_WORKERS_ACK = 'I_ACCEPT_TEST_WHATSAPP_SENDS'

function supabaseOrigin(input) {
  if (typeof input !== 'string' || !/^https:\/\/[a-z0-9-]+\.supabase\.co(?::443)?\/?$/i.test(input.trim())) return null
  return new URL(input.trim()).origin
}

export function isLegacyTestSupabaseUrl(input) {
  return supabaseOrigin(input) === LEGACY_TEST_SUPABASE_URL
}

export function isTestSupabaseUrl(input, configuredOrigins) {
  const origin = supabaseOrigin(input)
  if (!origin) return false
  return BUILTIN_TEST_ORIGINS.has(origin) ||
    (configuredOrigins ?? '').split(',').some(candidate => supabaseOrigin(candidate) === origin)
}
