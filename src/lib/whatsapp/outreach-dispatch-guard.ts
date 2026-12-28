/**
 * SOF-115 last-boundary check. Use only for a resolved WhatsApp recipient and
 * the authoritative creation time of the original work (not its retry, lease,
 * dispatch time, or a timestamp supplied by a request body).
 */

type CheckArgs = {
  p_account: string
  p_contact: string
  p_work_created_at: string
}

type GuardDb = {
  rpc(name: 'check_whatsapp_outreach_dispatch_v1', args: CheckArgs): PromiseLike<{
    data: unknown
    error: unknown
  }>
}

type DispatchIdentity = {
  accountId: string
  contactId: string
  workCreatedAt: string | null | undefined
}

export type OutreachDispatchDenial =
  | 'OUTREACH_WORK_UNVERIFIED'
  | 'OUTREACH_SUPPRESSED_OR_OLD_WORK'
  | 'OUTREACH_GUARD_UNAVAILABLE'

/** An adapter throwing this specific error has not called its provider. */
export class OutreachDispatchDenied extends Error {
  constructor(readonly code: OutreachDispatchDenial) {
    super(code)
    this.name = 'OutreachDispatchDenied'
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const exactTime =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

function isOffsetTimestamp(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false
  const match = exactTime.exec(value)
  if (!match || !Number.isFinite(Date.parse(value))) return false
  const [, year, month, day, hour, minute, second] = match.map(Number)
  if (year === 0 || month < 1 || month > 12 || day < 1 ||
      hour > 23 || minute > 59 || second > 59) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const maxDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= maxDays[month - 1]
}

export async function assertWhatsAppOutreachDispatchAllowed(
  db: GuardDb,
  { accountId, contactId, workCreatedAt }: DispatchIdentity,
): Promise<void> {
  if (!uuid.test(accountId) || !uuid.test(contactId) || !isOffsetTimestamp(workCreatedAt)) {
    throw new OutreachDispatchDenied('OUTREACH_WORK_UNVERIFIED')
  }

  let result: { data: unknown; error: unknown }
  try {
    // Preserve Postgres microseconds. Date -> ISO conversion would truncate
    // them and could reverse a decision near the successful lift cutoff.
    result = await db.rpc('check_whatsapp_outreach_dispatch_v1', {
      p_account: accountId,
      p_contact: contactId,
      p_work_created_at: workCreatedAt,
    })
  } catch {
    throw new OutreachDispatchDenied('OUTREACH_GUARD_UNAVAILABLE')
  }

  if (!result || result.error || typeof result.data !== 'boolean') {
    throw new OutreachDispatchDenied('OUTREACH_GUARD_UNAVAILABLE')
  }
  if (!result.data) throw new OutreachDispatchDenied('OUTREACH_SUPPRESSED_OR_OLD_WORK')
}
