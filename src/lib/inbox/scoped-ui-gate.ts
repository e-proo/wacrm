import { isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'

export function scopedInboxReadEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isOpenWATestProject(env.NEXT_PUBLIC_SUPABASE_URL ?? '', env.WACRM_TEST_SUPABASE_URLS ?? '') &&
    env.WACRM_INBOX_READ_API === 'test_only'
}

export function scopedInboxEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return scopedInboxReadEnabled(env) && env.WACRM_INBOX_SCOPED_UI === 'test_only'
}

// Independently gated writer. Neither the read flag nor policy preview enables it.
export function scopedInboxActionsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return scopedInboxEnabled(env) && env.WACRM_INBOX_ACTIONS === 'test_only'
}
