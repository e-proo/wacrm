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

**Implementation committed; CI/Migrations and TEST application are pending.** The commit is not yet considered verified or closed.

- TEST only is authorized for database application and acceptance.
- No Production change.
- No new live WhatsApp lookup and no message send. The reverse lookup and any send remain subject to separate explicit authorization.
- Acceptance B remains pending until that authorization is provided.
