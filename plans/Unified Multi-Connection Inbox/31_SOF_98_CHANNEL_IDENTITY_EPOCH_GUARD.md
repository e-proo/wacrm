# SOF-98 — OpenWA channel identity epoch guard

**Date:** 2026-12-02  
**Repository:** `e-proo/wacrm`  
**Branch:** `refactor/service-platform-v2`  
**Implementation commit:** `8b66414f57cfa17313e712d956b5929d04e13072`  
**TEST project:** `pqirsnfupofhulmewakq`

## 1. Finding

Migration 242 binds an Inbox recipient proof to the current account, contact, channel, connection, membership, session and instance. The channel own-number identity was checked against the connection at write/resolve time, but it was not persisted in the proof. If both `whatsapp_channels.identity_key` and `whatsapp_connections.phone_identity` were changed while the same membership row remained active, the prior proof could still appear current.

The channel table also had no identity-change trigger. Session/instance snapshots alone therefore did not fully represent the own-number identity epoch.

## 2. Additive correction

Migration `243_sof_98_openwa_channel_identity_epoch_guard.sql`:

- Adds `channel_identity_snapshot` to the private proof ledger; legacy rows without this evidence are revoked rather than backfilled with guessed history.
- Replaces the proof guard so inserts require an exact current `e164:...` channel identity matching the selected OpenWA connection, session, instance and active membership.
- Adds an `AFTER UPDATE` channel identity trigger. A change to `identity_key` (or channel account/provider scope) closes active memberships and revokes current OpenWA proofs in the same transaction.
- Introduces service-role-only `inbox_record_recipient_identity_proof_v3`; the snapshot-less v2 writer is revoked.
- Makes the shared proof resolver require the stored channel snapshot to equal the channel's current `identity_key`.
- Locks channel, connection and membership in parent-to-child order to align with the existing epoch invalidators and avoid introducing a channel-update/proof-write lock inversion.

No existing migration is edited.

## 3. Server verification path

The explicit Inbox verification route now reads and captures the exact channel `identity_key`, checks it against the selected connection's `phone_identity`, rechecks it after the provider lookup, and passes the snapshot to the v3 writer. A changed channel identity aborts persistence with `membership_changed`.

The shared recipient resolver remains the same resolver used by policy and final dispatch. Its database proof lookup now rejects a proof when the current channel identity differs, even if the connection's phone identity changed to match the new channel value.

## 4. Regression coverage

- Route test: channel and connection own-number identities change together during lookup; no proof is persisted.
- Resolver test: when both identities change, a proof lookup that returns no matching channel-snapshot proof fails closed for historical LID traffic.
- Migrations smoke: asserts the v3 writer/service-role ACL, v2 writer retirement, private proof-table browser denial, channel snapshot column, resolver predicate, insert guard and channel epoch invalidation trigger.

## 5. Verification state and authorization boundary

**TEST migration applied; database-level verification passed. Full CI and clean Migrations replay remain pending.** The implementation is not yet considered CI-verified or closed.

- TEST only is authorized for database application and acceptance.
- No Production change.
- No new live WhatsApp lookup and no message send. The reverse lookup and any send remain subject to separate explicit authorization.
- Acceptance B remains pending until that authorization is provided.


## 6. TEST evidence — 2026-12-02

- Supabase TEST migration `sof_98_openwa_channel_identity_epoch_guard` applied successfully; remote migration version: `20261202160826`.
- Passed on TEST: `inbox-recipient-proof-record-smoke.sql`, `verify-schema.sql`, `inbox-thread-recipient-result-smoke.sql`, `inbox-recipient-proof-atomic-open-smoke.sql`, `inbox-recipient-proof-lifecycle-smoke.sql`, `inbox-recipient-proof-scope-negative-smoke.sql`, `anon-security-definer-smoke.sql`, and `security-advisor-note001-completion-smoke.sql`.
- A rollback-only channel identity mutation verified that the new trigger closes the active membership. The enclosing subtransaction rolled back; the original channel identity and active membership were restored.
- Post-test readback: proof rows `0`; one active OpenWA membership; eleven historical OpenWA memberships. Service role can execute v3 writer/resolver; `anon` and `authenticated` cannot execute the writer or read the proof table; v2 writer is no longer executable by service role.
- The lifecycle smoke used the historical membership set and left no proof rows. The channel-trigger rollback probe used the active membership and left it unchanged after rollback.
- GitHub Actions returned no workflow run for implementation commit `8b66414f57cfa17313e712d956b5929d04e13072` or subsequent branch HEAD `ccf554d57fc59e954978a9bd8aadc3926245fe67`. Prior CI #1875 on `9f8eaa591d7399076b95540d1d1972b312bc0877` predates this change and is not evidence for it.
- OpenWA session status exposes `sessionId`, `status` and `phoneIdentity`, but no independent `instanceId`; null `instance_id` is expected. Migration 244 now treats NULL as an explicit exact snapshot using `IS NOT DISTINCT FROM`. The rollback smoke created/resolved a proof with NULL, then changed the connection instance to a value and verified membership closure plus rejection of the old proof; rollback restored all state. NULL is not a readiness blocker.
- No live WhatsApp lookup, message send, or Production change was performed. NOTE-001 remains open; do not claim production readiness.


## 7. Nullable OpenWA instance snapshot — 2026-12-02

The current OpenWA session-status contract returns `sessionId`, `status` and `phoneIdentity`, but no independent `instanceId`. A null `whatsapp_connections.instance_id` is therefore an expected provider state, not a missing value to fabricate.

Migration `244_sof_98_openwa_null_instance_snapshot_support.sql` (TEST remote version `20261202161736`) updates the proof guard, v3 writer and resolver to compare connection, membership and proof instance snapshots with `IS NOT DISTINCT FROM`. A null snapshot is accepted only when all relevant values are null. The existing connection epoch invalidator closes membership if the instance transitions from null to a value or changes again.

The updated TEST SQL smoke:
1. Creates a synthetic proof against the current null-instance membership.
2. Resolves the proof successfully with the exact null snapshot.
3. Temporarily changes `whatsapp_connections.instance_id`.
4. Confirms the membership closes and the old proof no longer resolves.
5. Rolls back and confirms the original null instance, active membership and zero proof rows are restored.

The test passed on TEST. No live provider lookup or message send was performed. Full CI and clean Migrations replay remain pending.
