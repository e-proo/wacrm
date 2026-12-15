import { isOpenWATest1Project, isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'

function defaultTest1Read(env: NodeJS.ProcessEnv): boolean {
  return env.WACRM_TEST1_RUNTIME === 'on' && isOpenWATest1Project(env.NEXT_PUBLIC_SUPABASE_URL)
}

function readFlag(flag: string | undefined, defaultOn: boolean): boolean {
  return flag === 'test_only' || (defaultOn && (flag === undefined || flag === ''))
}

export function scopedInboxReadEnabled(env = process.env): boolean {
  return isOpenWATestProject(env.NEXT_PUBLIC_SUPABASE_URL ?? '', env.WACRM_TEST1_RUNTIME ?? '') &&
    readFlag(env.WACRM_INBOX_READ_API, defaultTest1Read(env))
}

export function scopedInboxEnabled(env = process.env): boolean {
  return scopedInboxReadEnabled(env) &&
    readFlag(env.WACRM_INBOX_SCOPED_UI, defaultTest1Read(env))
}

// Independently gated writer. Neither the read flag nor policy preview enables it.
export function scopedInboxActionsEnabled(env = process.env): boolean {
  return scopedInboxEnabled(env) && env.WACRM_INBOX_ACTIONS === 'test_only'
}
