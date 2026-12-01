# SOF-94 — TEST schema audit and implementation decisions

**Date:** 2026-12-01  
**Repository:** `e-proo/wacrm`  
**Branch:** `refactor/service-platform-v2`  
**Implementation baseline:** `7278e6f070aa47dd2b3815a895b8909729c8532e`  
**Supabase environment:** TEST project `pqirsnfupofhulmewakq` (Postgres 17.11.0.003)  
**Linear:** SOF-94 — NEW-THREAD-01.01

## 1. Gate and current phase

- SOF-93's final documentation commit is `338fcc3f4cbc2d3dbcb617b2e9d524371bff1dfe`; CI run 1848 succeeded and SOF-93 is Done.
- SOF-94 has moved from schema-only preparation to additive database implementation on TEST.
- Four additive migrations have been applied to TEST and matching migration files are committed on `refactor/service-platform-v2`.
- TEST schema/security smoke checks passed without SQL errors. Full DoD is **not yet closed**: two-session concurrency acceptance and a positive proof-write/open-thread acceptance require a current ready OpenWA membership, which is not currently present in TEST.
- Production was not accessed or modified.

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
- That existing RPC rejects when `inbox_policy_context.recipient` is NULL. This is appropriate for its existing explicit-send-ready opening path, but is too strict for the new conversation workflow: an unresolved historical LID must still permit opening a read-only thread while preventing send.
- The existing RPC was not modified. A separate transactional recipient-open RPC was added.
- The new RPC does not insert messages, action intents, deferred events, or call a provider.

### Applied migrations before SOF-94

TEST migration history included the Inbox foundation and follow-ups through 235, including the 205 channel/thread foundation, 221 explicit action intents, and 234/235 OpenWA identity reuse. These applied migrations remain immutable.

## 3. Implementation decisions

### 3.1 Atomic open RPC

A private SECURITY DEFINER implementation is exposed through a narrow public SECURITY INVOKER facade granted only to `service_role`.

Contract:

- Inputs: trusted server-derived `p_account`, `p_actor`; exactly one of `p_contact` or `p_phone`; optional `p_name`; explicit `p_channel`, `p_connection`, `p_membership`.
- Provider is derived from stored account-scoped channel/membership/connection rows; no provider parameter is accepted as authority.
- Actor must be a member of the account with role owner/admin/agent.
- Exact active membership and matching non-archived connection are locked and validated; readiness is rechecked through `inbox_policy_context`.
- Phone accepts an unambiguous international representation `+?[1-9][0-9]{6,14}`, stores canonical `+digits`, and reuses the generated digits-only `phone_normalized` through the existing account-scoped unique index.
- No fuzzy/suffix matching; a concurrent contact insert is re-resolved through the exact account/phone key.
- CRM conversation and selected channel thread are created/reused through existing unique constraints and conflict re-resolution.
- The existing membership/policy scope is revalidated before return.
- Only the thread UUID is returned. Provider-native JIDs, session IDs, credentials and phone fingerprints are not returned.
- A recipient with no currently sendable destination may still open a thread; send readiness remains the independent policy resolver's responsibility.

### 3.2 Private recipient identity proof table

Added `wacrm_internal.inbox_recipient_identity_proofs`; `openwa_deferred_events` was not repurposed.

The table binds:

- `account_id, contact_id, channel_id, connection_id, membership_id`
- provider fixed to `openwa`
- native LID constrained to the `@lid` format
- keyed HMAC-SHA256 fingerprint (32 bytes) and positive key-version identifier; no plaintext phone or unsalted hash
- evidence source fixed to `openwa_reverse_lid`
- verifier actor, verification timestamp, expiry (strictly positive and no more than 24 hours), revocation/supersession timestamps and audit timestamp

Composite FKs bind the proof to `contacts(account_id,id)` and `whatsapp_channel_memberships(account_id,provider,channel_id,connection_id,id)`.

Lifecycle and integrity:

- Unique partial indexes allow only one current proof per contact/scope and prevent one current native LID from being assigned to two contacts in the same scope.
- Expired/replaced proofs must be superseded before a replacement can become current; revoked and superseded are terminal, mutually exclusive transitions.
- A trigger stamps `verified_at`, enforces expiry no more than 24 hours from insertion, validates the verifier's account role, and requires the exact OpenWA membership to be current and present in `inbox_read_ready_sessions`.
- Evidence fields are immutable. Service role cannot delete proof rows; it can only insert and make the one-way revoke/supersede transition.
- RLS is enabled with no browser policy. Browser roles have no table privileges and no access to either RPC. The private implementation and public invoker facade are both executable only by `service_role`.
- HMAC generation, key custody and domain-separated input binding remain trusted server responsibilities; never reuse the WhatsApp credential-encryption key.

## 4. TEST migration and repository evidence

### Supabase TEST

Applied successfully in project `pqirsnfupofhulmewakq`:

| TEST migration version | Name |
|---|---|
| `20261201184230` | `sof_94_inbox_recipient_proof_atomic_open` |
| `20261201184314` | `sof_94_inbox_recipient_proof_hardening` |
| `20261201184452` | `sof_94_inbox_recipient_proof_current_membership_guard` |
| `20261201184542` | `sof_94_inbox_recipient_proof_fk_indexes` |

### Repository files

Matching additive SQL files are committed:

- `supabase/migrations/236_sof_94_inbox_recipient_proof_atomic_open.sql`
- `supabase/migrations/237_sof_94_inbox_recipient_proof_hardening.sql`
- `supabase/migrations/238_sof_94_inbox_recipient_proof_current_membership_guard.sql`
- `supabase/migrations/239_sof_94_inbox_recipient_proof_fk_indexes.sql`
- `supabase/ci/inbox-recipient-proof-atomic-open-smoke.sql`
- `supabase/ci/inbox-recipient-proof-lifecycle-smoke.sql`
- `supabase/ci/inbox-recipient-proof-scope-negative-smoke.sql`

Migration files follow the repository's existing numbered naming convention. The Supabase MCP migration history versions above are recorded independently by the remote migration service. No applied migration was edited.

## 5. TEST verification performed

### Schema and ACL smoke

Executed against TEST without SQL errors:

- Proof table, private implementation and public invoker facade exist.
- RLS is enabled.
- `anon` and `authenticated` have no SELECT/INSERT/UPDATE/DELETE privileges on the proof table.
- `service_role` has SELECT/INSERT/UPDATE but no DELETE.
- Private function is SECURITY DEFINER; public facade is SECURITY INVOKER.
- Both functions are service-role-only.
- Contact-scope and native-LID current-proof unique indexes exist.
- Maximum-age and terminal-state constraints and current-membership trigger exist.
- Phone normalization accepts both `96777777777` and `+96777777777` as the same digits identity and rejects zero-prefixed/short examples.
- RPC definition writes only contacts/conversations/threads and has no message, action-intent, deferred-event or provider-send side effect.

### Lifecycle negative smoke

Executed against TEST without SQL errors:

- Expiry beyond 24 hours is rejected.
- An existing historical OpenWA membership is rejected for new proof insertion.
- Proof row count is unchanged after both rejected attempts.

The current TEST data has no active OpenWA membership for the tested connection; the OpenWA membership found is historical (`valid_until` is set). Therefore a positive proof insertion and positive recipient-open acceptance could not be safely exercised. No attempt was made to reactivate or alter that membership.

### Supabase advisors

- Security: `rls_enabled_no_policy` is INFO for the proof table by design: private server-only storage, no browser policies or grants. `auth_leaked_password_protection` remains a separate project-level WARN, not introduced by SOF-94.
- Performance: the first advisor pass identified two new unindexed proof-table FKs. Migration 239 added both covering indexes; the subsequent advisor pass reported no remaining unindexed FK finding for this table.
- The four proof indexes are currently reported as unused because no proof-consumption runtime has been deployed yet; this is expected before the subsequent server integration.
- No project-wide unrelated advisor debt was modified.

## 6. Security and concurrency acceptance still required

- Exact phone normalization and same-account creation/reuse through the actual RPC on an active ready Meta membership: passed, including plus/no-plus input.
- Same-account contact reuse without overwriting its name: not yet separately asserted.
- Concurrent same-phone open: passed; one contact, one conversation and one thread were observed for two concurrent calls.
- Same contact opened on a second channel: same CRM conversation and distinct channel thread remain to be tested.
- Wrong membership/connection and wrong actor are rejected before contact creation; the scope-negative smoke passed. Cross-account contact/channel isolation remains to be tested with fixtures.
- Historical OpenWA membership is rejected for proof creation. Positive current OpenWA membership proof acceptance is unavailable until a current ready OpenWA membership exists in TEST.
- Unresolved LID read-only opening and proof consumption by dispatch remain to be tested in the OpenWA integration work.
- Proof expiry upper bound is tested; revoke/supersede transitions and native-LID uniqueness still need fixture-backed acceptance.
- No message or action-intent row was created by the tested thread-open race; the RPC source contains no deferred-event/provider side effect.

The single-session lifecycle and scope-negative smokes cover expiry, stale-membership denial, wrong membership/connection and wrong actor rejection, with no orphan contact. In addition, two independent TEST SQL calls were executed concurrently against the active Meta channel using the same synthetic recipient, one as `+19995550123` and one as `19995550123`. Both returned the same thread UUID; post-checks found exactly one contact, one conversation and one thread, with zero messages and zero action intents. The temporary synthetic contact was deleted after verification and a follow-up query confirmed zero remaining contacts/conversations/threads for that phone. This verifies the atomic phone-open race and optional-plus normalization on Meta. It does not replace the positive OpenWA proof path, which remains pending because TEST has no current ready OpenWA membership.

## 7. Rollback and release

- Additive migrations only; migrations 022, 036, 205, 221, and 234/235 were not edited.
- Since these objects are applied, rollback must be a new forward corrective migration; do not rewrite migration history or delete CRM data.
- TEST only. Feature flags remain disabled by default until API/UI acceptance.
- No Production changes, provider sends, or live WhatsApp queries in SOF-94.

## 8. Remaining implementation work

1. Database schema, private proof ledger, atomic open RPC, RLS/ACL and advisor-driven FK indexes: implemented on TEST.
2. Static schema/ACL smoke and lifecycle negative smoke: executed on TEST.
3. Test existing-contact name preservation, same contact on a second channel, cross-account isolation, proof revoke/supersede and native-LID uniqueness. Complete positive OpenWA proof/read-only-thread acceptance when TEST has a current ready OpenWA membership fixture.
4. Integrate trusted HMAC generation and proof consumption in the server-side resolver/dispatch path through the dependent work items; browser must never receive the fingerprint or key.
5. Run the final GitHub CI and Migrations workflows on the final implementation HEAD; record exact successful runs.
6. Close SOF-94 only after the remaining acceptance evidence is complete.

## 9. References

- Parent product plan: `27_NEW_THREAD_01_NEW_CONVERSATION_AND_RECIPIENT_IDENTITY.md`
- Existing schema: `supabase/migrations/022_contact_phone_dedup.sql`, `036_conversation_contact_dedup.sql`, `205_inbox_channel_foundation.sql`, `221_inbox_explicit_action_intents.sql`
- Later identity-policy follow-ups: `234_openwa_reuse_known_conversation_identity.sql`, `235_openwa_reuse_identity_across_same_channel_epochs.sql`
- Supabase TEST RLS guidance: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase function guidance: https://supabase.com/docs/guides/database/functions
