import type { SupabaseClient } from '@supabase/supabase-js'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'
import { OutreachDispatchDenied } from '@/lib/whatsapp/outreach-dispatch-guard'

/** Explicitly opt-in on the pinned TEST project only; never a send grant. */
export function sof115TaskTextBindingEnabled(): boolean {
  return isOpenWATestProject() && process.env.WACRM_SOF115_TASK_FINAL_FENCE_REVIEW === 'true'
}

/** Review-only RPC resolves current ownership and the original task/firing in
 * SQL. No timestamp or evidence passed by an API client is authoritative. */
export async function assertSof115BoundTaskTextDispatch(
  db: SupabaseClient, input: {
    accountId: string; runId: string; reservationId: string; workerId: string
    contactId: string; conversationId: string; connectionId: string; provider: 'meta_cloud' | 'openwa'
  },
): Promise<void> {
  if (!sof115TaskTextBindingEnabled()) throw new OutreachDispatchDenied('OUTREACH_GUARD_UNAVAILABLE')
  const { data, error } = await db.rpc('check_sof115_bound_task_text_dispatch_v1', {
    p_account: input.accountId, p_run: input.runId, p_reservation: input.reservationId,
    p_worker: input.workerId, p_contact: input.contactId, p_conversation: input.conversationId,
    p_connection: input.connectionId, p_provider: input.provider,
  })
  if (!error && data === 'continue_existing_transport') return
  throw new OutreachDispatchDenied(!error && data === 'suppressed'
    ? 'OUTREACH_SUPPRESSED_OR_OLD_WORK' : 'OUTREACH_GUARD_UNAVAILABLE')
}
