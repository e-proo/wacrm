# SOF-94 — TEST schema audit and implementation decisions

**Date:** 2026-12-01  
**Repository:** `e-proo/wacrm`  
**Branch:** `refactor/service-platform-v2`  
**Audit HEAD:** `338fcc3f4cbc2d3dbcb617b2e9d524371bff1dfe`  
**Supabase environment:** TEST project `pqirsnfupofhulmewakq` (Postgres 17.11.0.003)  
**Linear:** SOF-94 — NEW-THREAD-01.01

## 1. Gate and current phase

- SOF-93's final documentation commit is `338fcc3f4cbc2d3dbcb617b2e9d524371bff1dfe`.
- GitHub Actions CI run **1848** for that exact SHA completed with `conclusion=success`.
- SOF-93 was moved to Linear `Done`; SOF-94 was moved to `In Progress`.
- This is implementation preparation and schema audit only. No TEST DDL or data writes have been performed for SOF-94, and Production was not accessed.

## 2. Verified existing schema — TEST

Read-only inspection of TEST's migration history and catalog confirmed:

### Contacts

- `public.contacts.user_id`, `account_id`, and `phone` are NOT NULL; `name` is nullable.
- `phone_normalized` is a stored generated column: digits extracted from `phone`.
- Existing unique partial index: `idx_contacts_account_phone_normalized(account_id, phone_normalized) WHERE phone_normalized <> ''`.
- Existing composite unique key: `contacts_account_id_id_uidx(account_id,id)`.

### Conversations

- `public.conversations.user_id`, `account_id`, and `contact_id` are NOT NULL.
- Existing unique index: `idx_conversations_account_contact(account_id,contact_id)`.
- Existing composite unique key: `conversations_account_id_id_uidx(account_id,id)`.

### Inbox channel and thread

- `public.whatsapp_channels` is account/provider scoped; channel identity is constrained by provider.
- `public.whatsapp_channel_memberships` carries account/provider/channel/connection/current-epoch scope. Current membership is `valid_until IS NULL`; its composite unique key supports a scope-bound FK.
- `public.inbox_threads` already has `UNIQUE(account_id,conversation_id,channel_id)` and provider/channel/account composite constraints.
- `public.inbox_read_ready_sessions(account)` is the existing server-side readiness source for exact channel/connection membership.

### Existing RPC behavior

- `wacrm_internal.inbox_open_explicit_thread` is SECURITY DEFINER and service-role-only. It validates actor, contact, membership and connection; creates/reuses conversation and thread; then checks policy context.
- That existing RPC rejects when `inbox_policy_context.recipient` is NULL. This is appropriate for its existing explicit-send-ready opening path, but is too strict for the new conversation workflow: the approved product plan requires an unresolved historical LID to still permit opening a read-only thread while preventing send.
- Do not change the existing RPC's behavior. Add a separate transactional recipient-open RPC that validates the selected current membership/readiness but does not require a send recipient to exist.
- The new RPC must not insert messages, action intents, deferred events, or call a provider.

### Applied migrations

TEST migration history includes the existing Inbox foundation and later follow-ups through 235, including the 205 channel/thread foundation, 221 explicit action intents, and 234/235 OpenWA identity reuse. These applied migrations are immutable; the new work must be additive.

## 3. Implementation decisions

### 3.1 Atomic open RPC

Add a private SECURITY DEFINER function, exposed only through a narrow public SECURITY INVOKER wrapper granted to `service_role`.

Proposed contract:

- Inputs: trusted server-derived `p_account`, `p_actor`; exactly one of `p_contact` or `p_phone`; optional `p_name`; explicit `p_channel`, `p_connection`, `p_membership`.
- Derive provider from the stored channel/connection rows; do not accept provider as authority from the browser.
- Validate actor membership in `profiles` and role in owner/admin/agent.
- Lock and validate the exact active membership and matching non-archived connection; require the selected channel/connection to appear in `inbox_read_ready_sessions`.
- For a phone recipient, accept only a strict international E.164-like input (`+?[1-9][0-9]{6,14}`), store canonical `+digits`, and rely on the generated `phone_normalized` plus existing unique index for exact account-scoped reuse.
- On contact conflict, re-read the winning row after the unique-index conflict. Never suffix-match, fuzzy-match, or cross accounts.
- Create/reuse the CRM conversation and selected channel thread using existing unique constraints and `ON CONFLICT DO NOTHING` followed by a scoped re-read.
- Revalidate the locked membership scope before returning.
- Return only safe IDs and created/reused flags. Never return provider-native JIDs, session IDs, or credentials.
- A recipient with no currently sendable destination may still open the thread; send readiness remains the policy resolver's responsibility.

### 3.2 Private recipient identity proof table

Add `wacrm_internal.inbox_recipient_identity_proofs`; do not repurpose `openwa_deferred_events`.

Required binding:

- `account_id, contact_id, channel_id, connection_id, membership_id`
- provider fixed to `openwa`
- native LID with strict `@lid` format
- keyed phone HMAC fingerprint and key-version identifier (never plaintext phone or unsalted SHA-256)
- evidence source fixed to `openwa_reverse_lid`
- verifier actor, verification timestamp, expiry (strictly positive and no more than 24 hours), revocation/supersession state and audit timestamps

Use composite FKs to `contacts(account_id,id)` and `whatsapp_channel_memberships(account_id,provider,channel_id,connection_id,id)`. Enforce one current proof per contact/scope and prevent one current native LID from being assigned to two contacts in the same scope. Expired/superseded proofs must not block a new proof; the proof service must transition stale current rows before inserting a replacement.

Enable RLS and explicitly revoke browser-role access. Grant only the narrow server role required by the application. No browser RPC may read or mutate the proof table.

The HMAC must be computed by trusted server code using a dedicated versioned secret and a domain-separated input that binds the account/contact/channel/connection/membership and normalized phone. Do not reuse the WhatsApp credential-encryption key as an HMAC key.

## 4. Security and concurrency tests required

- Exact phone normalization: `96777777777` and `+96777777777` resolve to the same account contact.
- Invalid, local/ambiguous, zero-prefixed, too-short and too-long numbers are rejected.
- Same-account exact contact reuse; no name overwrite on reuse.
- Concurrent same-phone open: one contact, one conversation, one thread for a channel.
- Same contact opened on a second channel: same CRM conversation, distinct channel thread.
- Concurrent opens for an existing contact are idempotent.
- Wrong-account actor/contact/channel/connection/membership and forged provider are rejected.
- Inactive/changed membership, archived or non-ready connection are rejected with no orphan contact/conversation/thread.
- Unresolved LID still permits opening a read-only thread; it does not authorize sending.
- Proof composite scope rejects cross-account/contact/channel/connection/membership reuse.
- Proof expiry, revocation, supersession and native-LID uniqueness are enforced.
- `anon` and `authenticated` cannot SELECT/INSERT/UPDATE/DELETE the private proof table or execute its write functions.
- Assert no message, action-intent or deferred-event row is created by opening a thread.

## 5. Rollback and release

- Additive migration only; do not edit migrations 022, 036, 205, 221, or any applied migration.
- Rollback is a new forward corrective migration if the additive objects have been deployed; do not rewrite migration history or delete CRM data.
- TEST only. Feature flags remain disabled by default until later API/UI acceptance.
- No Production changes, provider sends, or live WhatsApp queries in SOF-94.

## 6. Remaining implementation work

1. Complete source review of existing contact creation/account scoping and migration smoke conventions.
2. Generate the migration using the repository's Supabase CLI workflow, review the SQL, and add the migration file.
3. Apply the additive migration to TEST only.
4. Add and run SQL smoke for concurrency, scope denials, rollback/no-orphan behavior, proof scope and expiry.
5. Run Supabase security advisors and inspect function/table ACLs.
6. Run GitHub CI and migration workflow on the exact final HEAD.
7. Record TEST evidence and close SOF-94 only after every DoD item is verified.

## 7. References

- Plan: `27_NEW_THREAD_01_NEW_CONVERSATION_AND_RECIPIENT_IDENTITY.md`
- Existing schema: `supabase/migrations/022_contact_phone_dedup.sql`, `036_conversation_contact_dedup.sql`, `205_inbox_channel_foundation.sql`, `221_inbox_explicit_action_intents.sql`
- Later identity-policy follow-ups: `234_openwa_reuse_known_conversation_identity.sql`, `235_openwa_reuse_identity_across_same_channel_epochs.sql`
- Supabase TEST RLS guidance: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase function guidance: https://supabase.com/docs/guides/database/functions


## 8. Existing application contact path — compatibility findings

Further source review confirmed:

- Existing `POST /api/v1/contacts` calls `findOrCreateContact`, which uses `findExistingContact`; that helper allows a last-eight-digit trunk-prefix fuzzy match. It is not suitable for this workflow's exact-match rule and must not be reused for the atomic Inbox RPC.
- The existing contact API strips formatting and stores digits-only phone values; the new RPC should preserve that canonical storage convention while strictly validating the international input before stripping formatting.
- The existing contact API defaults a missing display name to the phone number. The New Conversation workflow explicitly allows an optional name, so the new RPC should leave `name` NULL when omitted and must never overwrite an existing contact name on reuse.
- `contacts.user_id` is required. For this authenticated Inbox action, attribute a newly created contact to the verified actor (`p_actor`), not to a client-supplied user or an unrelated API-key audit owner.
- Current `POST /api/inbox/threads` is contact-only, accepts four keys and calls `inbox_open_explicit_thread`. Preserve this behavior for existing callers; the contact-or-phone request contract belongs to the later SOF-96 API task.

These are compatibility constraints for SOF-94's database contract and SOF-96's route extension.
