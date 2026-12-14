import { hasAgentManagementCapability, type AccountRole } from '@/lib/auth/roles';

export function shouldMountOutreachRelease(
  flag: string | undefined,
  role: AccountRole | null,
): boolean {
  return flag === 'true' && role !== null &&
    hasAgentManagementCapability(role, 'agents.manage_outreach');
}

export type OutreachReleaseState =
  | { state: 'eligible'; version: string }
  | { state: 'waiting' | 'not_suppressed' | 'admin_blocked' | 'unavailable' };

export const OUTREACH_RELEASE_ENDPOINT = '/api/agent-tasks/outreach-suppression/release';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UNAVAILABLE: OutreachReleaseState = { state: 'unavailable' };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function parseOutreachReleaseState(value: unknown): OutreachReleaseState {
  const { state, version } = asRecord(value);
  if (state === 'eligible' && typeof version === 'string' && UUID.test(version)) {
    return { state, version };
  }
  if (state === 'waiting' || state === 'not_suppressed' || state === 'admin_blocked') {
    return { state };
  }
  return UNAVAILABLE;
}

export async function readOutreachReleaseState(
  contactId: string,
  signal: AbortSignal,
): Promise<OutreachReleaseState> {
  try {
    const response = await fetch(
      OUTREACH_RELEASE_ENDPOINT + '?' + new URLSearchParams({ contactId }),
      { cache: 'no-store', credentials: 'same-origin', signal },
    );
    return response.ok ? parseOutreachReleaseState(await response.json()) : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

export type OutreachReleaseAttempt = { contactId: string; requestId: string; version: string };

export function outreachReleaseAttempt(
  previous: OutreachReleaseAttempt | null,
  contactId: string,
  version: string,
  makeId: () => string,
): OutreachReleaseAttempt {
  if (previous?.contactId === contactId && previous.version === version) return previous;
  return { contactId, version, requestId: makeId() };
}

export async function submitOutreachRelease(
  attempt: OutreachReleaseAttempt,
  signal: AbortSignal,
): Promise<'released' | 'stale' | 'unconfirmed'> {
  try {
    const response = await fetch(OUTREACH_RELEASE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
      body: JSON.stringify(attempt),
      signal,
    });
    if (response.status === 409) return 'stale';
    if (response.status !== 200) return 'unconfirmed';
    const body = asRecord(await response.json());
    return body.released === true && typeof body.replayed === 'boolean' ? 'released' : 'unconfirmed';
  } catch {
    return 'unconfirmed';
  }
}
