import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(process.cwd() + '/' + path, 'utf8')

/**
 * Tables that public migrations grant to service_role only. The authenticated
 * role has no SELECT on them, so a caller-scoped read does not return "no rows";
 * PostgREST fails with `permission denied for table <name>` and the scoped action
 * is rejected as pre_dispatch_denied before any provider call.
 *
 * Verified on Supabase TEST (2026-12-05) with
 * has_table_privilege('authenticated', oid, 'SELECT') = false for each entry.
 */
const SERVICE_ROLE_ONLY = [
  'inbox_message_memberships',
  'inbox_verified_message_evidence',
  'inbox_native_namespace_proofs',
  'whatsapp_channels',
  'whatsapp_channel_memberships',
  'whatsapp_connection_credentials',
  'whatsapp_connection_guardrails',
  'whatsapp_guardrail_events',
  'whatsapp_openwa_pilot_allowlist',
  'whatsapp_openwa_pilot_admission_events',
]

/** Receivers that carry service_role: the server-only client or an admin client. */
const PRIVILEGED = new Set(['privilegedDb', 'serverDb', 'adminDb', 'supabaseAdmin'])

function protectedReads(source: string): { receiver: string; table: string }[] {
  const pattern = /([A-Za-z_$][\w$]*)(?:\(\))?\s*\.from\('([a-z_]+)'\)/g
  const found: { receiver: string; table: string }[] = []
  for (const match of source.matchAll(pattern)) {
    if (SERVICE_ROLE_ONLY.includes(match[2])) found.push({ receiver: match[1], table: match[2] })
  }
  return found
}

describe('scoped OpenWA send path client privileges', () => {
  it('reads every service-role-only table of the recipient resolver through the privileged client', () => {
    const source = read('src/lib/whatsapp/transport/openwa/recipient.ts')
    const reads = protectedReads(source)

    // The resolver must keep reaching the channel, membership and ingress
    // provenance rows; the guard exists to pin down which client reads them.
    expect(reads.map((r) => r.table)).toEqual(expect.arrayContaining([
      'whatsapp_channels',
      'whatsapp_channel_memberships',
      'inbox_message_memberships',
    ]))
    for (const entry of reads) {
      expect(entry.receiver, `${entry.table} must be read with the privileged client`).toBe('privilegedDb')
    }
  })

  it('keeps CRM rows (conversation, contact, message history) on the caller-scoped client', () => {
    const source = read('src/lib/whatsapp/transport/openwa/recipient.ts')
    // RLS-scoped reads stay on `db`; only the explicit service_role tables above
    // may switch clients, so an accidental widening is visible in review.
    expect(source).toContain("db.from('conversations')")
    expect(source).toContain("db.from('contacts')")
    expect(source).toContain("db.from('messages')")
    expect(source).toContain("db.from('whatsapp_connections')")
  })

  it('never reads service-role-only tables from the send core without the admin client', () => {
    for (const file of ['src/lib/whatsapp/send-message.ts', 'src/lib/inbox/scoped-native-actions.ts']) {
      for (const entry of protectedReads(read(file))) {
        expect(PRIVILEGED.has(entry.receiver), `${file}: ${entry.table} read by ${entry.receiver}`).toBe(true)
      }
    }
  })
})
