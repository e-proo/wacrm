# NEW-THREAD-01 — New Conversation: International Phone Creation & OpenWA Recipient Identity

**Status:** Owner-approved independent follow-on work package; implementation in progress on TEST; CI and acceptance gates remain open  
**Date:** 2026-12-01  
**Repository:** e-proo/wacrm  
**Source branch:** refactor/service-platform-v2  
**Approval baseline HEAD:** 7d1987d41aa630e4f1902be42547b0fc65d36c92  
**Linear project:** WACRM Unified Multi-Connection Inbox (P-SOF-3)  
**Relationship to FIX-07:** Independent work. It does not extend, replace, block, or close SOF-91 / FIX-07.

---

## 1. Objective

Deliver one coherent **New Conversation** workflow with two separately accepted recipient paths:

- **A — New international phone:** enter a valid international phone that is not yet in CRM; reuse an exact account-scoped contact match or create one, then create/reuse the CRM conversation and channel Inbox thread.
- **B — Existing contact with historical OpenWA LID:** verify the selected contact phone against the currently selected OpenWA session using the existing reverse phone-to-LID contract, persist a short-lived server-only proof scoped to the current account/contact/channel/connection/membership, and use the verified native recipient consistently in policy and dispatch.

Opening a thread must never send a message. Acceptance for A does not substitute for acceptance for B, or vice versa.

## 2. Baseline verified at approval

- Branch HEAD is 7d1987d41aa630e4f1902be42547b0fc65d36c92.
- GitHub Actions on that exact HEAD: Full CI #1837 succeeded; Migrations #602 succeeded. These are baseline evidence only, not verification of NEW-THREAD-01.
- The existing UI in src/components/inbox/scoped-new-thread-dialog.tsx only selects an existing CRM contact.
- The existing POST /api/inbox/threads path in src/lib/inbox/scoped-action-route.ts accepts contactId, channelId, connectionId and provider; it binds the current membership server-side and calls inbox_open_explicit_thread.
- Migration 221 implements contact-based explicit thread opening. It does not create a CRM contact from a raw phone.
- Existing data constraints already provide important deduplication foundations: account-scoped normalized contact phone uniqueness (migration 022), one CRM conversation per account/contact (migration 036), and one Inbox thread per account/conversation/channel (migration 205). Confirm exact current indexes and contact required fields again before writing the additive migration.
- src/components/ui/international-phone-input.tsx already exists and should be reused.
- src/lib/whatsapp/transport/openwa/recipient.ts currently uses the latest inbound provider_chat_id on the exact connection when one exists; an invalid or missing native ID fails closed. It uses the phone fallback only for an outbound-only conversation with no inbound message on that connection.
- src/lib/inbox/provider-policy.ts and src/lib/whatsapp/send-message.ts both call resolveOpenWAConversationRecipient. Any new proof must be consumed consistently by both paths.
- The existing Inbox policy RPC is server-side and already binds account, actor, thread, channel, connection and membership. Extend its authoritative decision additively; do not replace it with client-side readiness logic.

## 3. Important existing OpenWA LID capability — reuse, do not duplicate

The earlier assumption that WACRM needs a new Gateway endpoint is superseded by the current code and upstream contract review.

### Existing WACRM implementation

- NOTE-017 / NOTE-018 and plan plans/WhatsApp Multi-Provider OpenWA Integration/13_OPENWA_LID_INBOUND_AND_RECEIPT_RECONCILIATION.md document the durable unresolved-LID path and manual reverse identity verification.
- src/app/api/whatsapp/connections/openwa/[connectionId]/reconciliation/route.ts already handles the TEST-only action verify_phone.
- That route validates the unresolved event, exact account/connection/session/own-phone/instance binding and ready status, then calls the existing reverse lookup on the same session.
- It persists verified_phone, verification_source=openwa_reverse_lid and verified_at only on the corresponding openwa_deferred_events record.
- Migration 180 adds those proof columns to the deferred-event ledger. It is not a general-purpose CRM recipient identity store and must not be repurposed by inserting synthetic deferred events.
- src/lib/whatsapp/transport/openwa/deferred-worker.ts rechecks the reverse mapping on the same session and enforces a maximum proof age of 24 hours before resuming the original inbound event.
- src/lib/whatsapp/transport/openwa/sender-phone.ts implements the opposite direction (LID-to-phone) for signed inbound hydration; it is not the phone-to-LID resolver needed for outbound recipient routing.

### Existing upstream Gateway contract

Upstream repository: https://github.com/rmyndharis/OpenWA  
Upstream main HEAD reviewed for planning: 24816d8b74657d95741015aab1489cceb8c906ce (2026-12-01).

The current upstream contact controller exposes GET /api/sessions/{sessionId}/contacts/{number}/lid and returns { number, lid }. A null LID is a valid no-mapping result; it is not equivalent to a network/engine failure. The endpoint documentation distinguishes an unregistered number via the number-check endpoint. The route requires an OPERATOR API key with CONTACTS_READ capability and a ready session. Its documentation warns that these lookups query WhatsApp and bulk lookups can put the linked account at risk.

### Required first implementation gate

Task NEW-THREAD-01.00 must inspect the exact Gateway version actually deployed for the selected WACRM TEST connection, its route contract, session readiness behavior and API-key capability. Reuse the existing reverse lookup; do not create a parallel Gateway endpoint unless this audit proves the deployed Gateway lacks the documented route. If a Gateway upgrade or permission adjustment is needed, keep it as an explicit, separately reviewed dependency.

For Inbox use, the existing NOTE-018 verification route cannot be called as-is because it requires a deferred unresolved_identity event. Extract/reuse its safe same-session lookup and proof-validation logic, but persist Inbox recipient proof in a dedicated server-only model. Do not mutate or fake deferred intake events.

## 4. Product and UI design

Extend the existing New Conversation dialog; do not create a second dialog or CRM flow.

### Channel and connection

- Keep the current explicit channel and ready connection selection.
- Display provider, channel label, connection label and readiness distinctly.
- The server derives provider and account scope from verified records; client values are selectors, not authority.
- Never silently switch to a sibling connection or another provider.

### Recipient choices

Provide two clear modes:

1. Existing CRM contact — preserve current search and selection behavior.
2. New phone number — reuse InternationalPhoneInput.

Phone entry requirements:

- Accept international digits with or without a leading plus where parsing is unambiguous.
- Normalize to one canonical international representation before lookup or write.
- Example: 96777777777 and +96777777777 resolve to the same normalized identity.
- Do not infer a country from ambiguous local digits. Require an explicit country/region when needed.
- Optional contact display name; do not overwrite an existing contact's name merely because the user opens a thread.
- Exact account-scoped phone match reuses the existing contact. Never fuzzy-match suffixes or merge contacts across accounts.

### LID readiness in the conversation

- If the selected OpenWA connection has a usable current-session native recipient or a valid current proof, normal composer behavior remains.
- If historical LID exists but is not proven for the current membership, open the thread in read-only mode and explain that recipient identity needs verification.
- Offer an explicit user action such as “تحقق من هوية المستلم”. Do not issue reverse lookups automatically on every dialog open, on every policy refresh, or in bulk.
- Show clear outcomes: verified, no mapping, ambiguous/mismatch, session unavailable, proof expired, rate-limited.
- Never display native JIDs, API keys, session credentials or private provider payloads in browser responses.

## 5. API and server orchestration

Extend POST /api/inbox/threads with a discriminated recipient model while preserving the existing contactId request shape as a backwards-compatible alias during rollout.

Proposed recipient variants:

- Existing contact: recipient.type=contact and recipient.contactId.
- New number: recipient.type=phone, recipient.phone and optional recipient.name.

Both variants also require the explicit channelId and connectionId. Provider is derived from the server-side channel/connection records; if a legacy provider field remains accepted temporarily, it must be validated against those records.

Server requirements:

- Derive account and actor from authenticated requireRole context. Never trust account_id, tenant_id, actor_id or provider credentials from request JSON.
- Validate same-account contact, channel, connection and active membership.
- Recheck membership and connection readiness transactionally.
- Preserve Same-Origin checks, bounded body size, rate limits and typed errors.
- Make repeated/concurrent opens idempotent through database uniqueness and conflict re-resolution.
- Return contact_id, conversation_id, thread_id, whether the contact was created or reused, and a safe send-readiness/reason code.
- Never return provider_chat_id, native JID, session_id, API key or credentials.
- Opening the thread creates no message, no action intent for sending, and no provider request except the explicit LID verification action.

Add a separate authenticated Inbox verification action for the selected thread/connection. It derives the contact phone from the CRM row rather than trusting a phone supplied by the browser, and invokes only the existing reverse lookup against the exact selected ready session.

Suggested typed errors include invalid_phone, contact_conflict, channel_not_active, connection_not_ready, membership_changed, recipient_unverified, recipient_identity_ambiguous, identity_lookup_unavailable, identity_no_mapping, rate_limited and forbidden. Do not collapse these into a generic permission/connection error.

## 6. Database design

### Reuse existing schema and constraints

- contacts and phone_normalized
- conversations unique by account_id/contact_id
- whatsapp_channels and whatsapp_connections
- whatsapp_channel_memberships as the current verified channel/connection epoch
- inbox_threads unique by account_id/conversation_id/channel_id
- messages.provider_chat_id as the server-owned original OpenWA 1:1 identity
- inbox_open_explicit_thread and existing Inbox policy context as the starting points

### Additive database work

Do not edit migrations 022, 036, 205 or 221, or any other applied migration.

Add a new migration that provides a transactional recipient-open RPC (new name preferred, e.g. inbox_open_thread_for_recipient) which:

1. Validates authenticated account/actor and exact active channel/connection/membership.
2. For a phone recipient, normalizes and validates the international number server-side.
3. Reuses an existing same-account contact by exact phone_normalized match, or inserts one using all current required contact fields.
4. Handles concurrent inserts through the existing unique constraint and resolves the winning contact; never creates duplicates.
5. Creates or reuses the unique CRM conversation.
6. Creates or reuses the unique Inbox thread for the selected channel.
7. Returns stable identifiers and a created/reused result.
8. Performs no message insert and no provider send.
9. Rolls back the whole operation if scope or authorization fails.

### Inbox recipient identity proof

A dedicated private table is required for a verified current-session recipient mapping because the existing deferred-event proof columns are intentionally tied to an inbound deferred event.

Proposed table: wacrm_internal.inbox_recipient_identity_proofs.

Minimum attributes:

- id
- account_id, contact_id, channel_id, connection_id, membership_id
- provider fixed to openwa
- provider_chat_id returned by the current selected session
- a keyed phone fingerprint (not a plain duplicated phone and not an unsalted SHA-256 of a low-entropy phone)
- evidence_source fixed to openwa_reverse_lid
- verified_by, verified_at, expires_at
- timestamps / revocation or supersession metadata as required

Constraints and access:

- Composite scope must bind account, contact, channel, connection and current membership.
- The proof must expire (initial policy: no more than 24 hours, matching NOTE-018 freshness) and become unusable when membership changes, connection is archived/not ready, channel identity changes, or the contact phone changes.
- A native JID must not be bound to multiple contacts within the same account/channel/connection/membership scope.
- Use RLS and explicit deny for anon/authenticated; service-role/server functions only. No browser SELECT/INSERT/UPDATE/DELETE or RPC write grants.
- The server computes/verifies the keyed phone fingerprint. Do not expose native identity or phone proof to the browser.
- No synthetic messages or deferred events may be created to hold proof.

Use SECURITY DEFINER only where required, with fixed search_path, explicit ownership, narrow grants and internal validation. Keep tenant isolation even when service_role is used.

## 7. OpenWA identity and recipient resolution

### Explicit lookup

- Reuse GET /api/sessions/{sessionId}/contacts/{phone}/lid on the exact selected session.
- Parse only the documented response and validate the returned LID format.
- Distinguish lid=null from timeout, 404/unsupported route, engine-not-ready and permission errors.
- Bound the lookup timeout and rate-limit user-triggered attempts per account/connection/contact.
- No batch lookup and no automatic repeated polling.
- The endpoint is read-only with respect to WACRM and sends no WhatsApp message, but it does query WhatsApp; require explicit action and the documented Gateway API-key capability.

### One authoritative resolver

Use one server-side recipient resolver for both Inbox policy and final dispatch. The resolver must return the same exact destination that policy authorized.

Resolution order:

1. Latest valid inbound native chat identity on the exact selected connection when its account/channel/membership provenance is valid.
2. Unexpired Inbox recipient proof bound to the exact current contact/channel/connection/membership and unchanged phone.
3. Direct phone fallback only when the selected connection has no inbound history or unresolved/conflicting LID evidence for this conversation.
4. Fail closed on unresolved inbound identity, proof mismatch/expiry, channel/session mismatch or ambiguous mapping.

When a legacy inbound LID lacks current membership provenance, a successful explicit reverse lookup on the selected current session can establish a new current-session proof. Use the returned current-session JID; do not infer it from old LID digits. A changed LID is not a reason to transplant the old JID; the current selected session's exact verified mapping is the candidate.

Integrate the same resolver into:

- inbox_policy_context / provider-policy.ts
- resolveOpenWAConversationRecipient
- send-message.ts and final pre-dispatch recheck

No policy bypass, no fallback to another session, no blind resend after ambiguous provider outcomes. Preserve idempotency and reconciliation.

## 8. Meta behavior

Meta remains the official/default production provider. This work must not alter Meta adapter selection, templates, or the 24-hour customer-service window.

- Opening a Meta thread and creating a CRM contact does not send a message.
- Free-form outbound outside the allowed window remains blocked.
- Approved templates remain required when policy says so.
- No automatic Meta-to-OpenWA fallback and no bypass of Meta rules.

## 9. Implementation sequence / Linear task breakdown

The parent work item is NEW-THREAD-01. Child tasks are intended to be created in the WACRM Unified Multi-Connection Inbox Linear project.

| Task | Scope | Dependency |
|---|---|---|
| NEW-THREAD-01.00 | Audit deployed OpenWA contract and reuse NOTE-018 reverse LID verification | First gate |
| NEW-THREAD-01.01 | Additive schema, private proof table and atomic recipient-open RPC | .00 |
| NEW-THREAD-01.02 | Session-scoped OpenWA LID proof service using the existing Gateway endpoint | .00, .01 |
| NEW-THREAD-01.03 | Contact-or-phone scoped API, transactional orchestration and typed errors | .01, .02 |
| NEW-THREAD-01.04 | New Conversation UI with existing contact and international phone modes | .03 |
| NEW-THREAD-01.05 | One recipient resolver shared by Inbox policy and final dispatch | .02, .03 |
| NEW-THREAD-01.06 | Automated, tenant-isolation, concurrency and provider regression tests | .04, .05 |
| NEW-THREAD-01.07 | TEST migration, SQL smoke, CI and separate A/B acceptance | .06 |

Tasks .01 and .02 must not introduce a parallel CRM, inbox or OpenWA transport subsystem. .00 may conclude that the deployed Gateway already supports the route; no new Gateway endpoint is presumed.

## 10. Acceptance matrix

### A — Brand-new international phone

- Accept 96777777777 and +96777777777 as the same normalized number.
- Reject malformed, ambiguous or out-of-range numbers.
- Reuse a same-account contact if exact phone_normalized match exists.
- Create a new contact if none exists, with optional name.
- Concurrent duplicate requests produce one contact, one conversation and one thread per channel.
- A second channel creates/reuses its own channel thread without duplicating the CRM conversation.
- No cross-account matching or disclosure.
- A valid phone does not claim WhatsApp registration. If the number is not registered, CRM creation/open remains valid and the provider rejection is reported distinctly.
- Opening never inserts a message or sends a provider request.

### B — Existing CRM contact with old/unresolved LID

- Select the existing contact and exact ready OpenWA channel/connection.
- A prior unresolved LID with no current membership proof remains blocked until explicit verification.
- Verify the contact's stored phone against the current selected session using the existing reverse lookup.
- Persist a proof scoped to current account/contact/channel/connection/membership and a bounded expiry.
- Policy preview and final dispatch resolve to the same provider_chat_id.
- Test a different sibling connection: no proof transfer.
- Test reconnect/new membership epoch: old proof is unusable until reverified.
- Test changed contact phone, changed channel own-number identity, expired proof, null LID, mismatch, 503/timeout and engine-not-ready: fail closed with a distinct reason.
- No phone-to-LID guess, no LID-digit-to-phone conversion, no blind resend.

### C — Security and compatibility

- Wrong-account contact/channel/connection and forged client account/actor/provider are rejected.
- Archived/unready connection and inactive membership are rejected.
- Browser cannot read or mutate proof table; no credentials or native IDs in responses/logs.
- Rate limiting prevents repeated/bulk reverse lookups.
- Meta window/template behavior is unchanged.
- Task/broadcast/automation sender bindings are unchanged.
- Existing contact-only API callers remain compatible during rollout.
- Full regression, SQL smoke and CI run on the exact final HEAD.

### D — Visual acceptance

- Desktop and mobile.
- Arabic RTL and English LTR.
- Dark and light themes.
- Keyboard/focus and accessible controls.
- Loading, success, invalid phone, existing contact, new contact, no mapping, expired proof and read-only blocked states.
- The dialog and thread clearly distinguish opening from sending.

## 11. Definition of Done

**Implementation complete**
- Both recipient paths implemented.
- Atomic contact/conversation/thread creation and proof storage.
- Shared resolver used by policy and dispatch.
- Error taxonomy, audit and automated tests present.

**CI verified**
- Full CI and Migrations workflow both complete/success on the exact final HEAD.

**TEST verified**
- Additive migration applied to TEST only.
- SQL smoke, RLS/grant negatives, API and concurrency tests pass.
- No fixture data left behind.

**Live acceptance complete**
- A and B accepted independently using explicitly authorized TEST sessions/numbers.
- One controlled send per approved scenario only after policy readiness and explicit test authorization.
- Actual provider evidence captured; no delivery claims from API success alone.
- Ambiguous outcomes reconciled; no blind resend.

**Production ready**
- Not part of this work package. Requires separate explicit production authorization and independent security/operational gates, including current NOTE-001/Supabase Advisor review. No Production changes under NEW-THREAD-01.

## 12. Rollback and safety

- Additive migrations only; no edits to previously applied migrations.
- Feature flags remain off by default and TEST-only until acceptance.
- Disable new phone creation and identity lookup independently if needed.
- Do not delete created CRM contacts or conversations as a rollback strategy.
- Revoke/expire new proofs without deleting historical messages.
- Preserve Meta routing and all existing guardrails.
- No production writes, live sends, automatic retries or session deletion under this plan.

## 13. Approval boundary

Owner approval recorded 2026-12-01 for the independent work package and planning/Linear breakdown. On 2026-12-02 the owner separately authorized execution of SOF-95 through SOF-100 on TEST only. Live provider lookups and sends remain separately authorized operations; Production remains outside this authorization.

FIX-07 / SOF-91 remains independent and open until its own visual/live Definition of Done is satisfied.


## 14. Linear tracking

Parent: [SOF-92 — NEW-THREAD-01](https://linear.app/eproo/issue/SOF-92/new-thread-01-new-conversation-international-phone-creation-openwa)

| Task | Linear issue | Description |
|---|---|---|
| NEW-THREAD-01.00 | [SOF-93](https://linear.app/eproo/issue/SOF-93/new-thread-0100-audit-deployed-openwa-reverse-lid-contract-and-reuse) | Audit deployed Gateway contract and reuse NOTE-018 |
| NEW-THREAD-01.01 | [SOF-94](https://linear.app/eproo/issue/SOF-94/new-thread-0101-additive-recipient-proof-schema-and-atomic) | Additive proof schema and atomic contact/thread RPC |
| NEW-THREAD-01.02 | [SOF-95](https://linear.app/eproo/issue/SOF-95/new-thread-0102-reuse-openwa-reverse-lookup-for-current-session-inbox) | Current-session OpenWA proof service |
| NEW-THREAD-01.03 | [SOF-96](https://linear.app/eproo/issue/SOF-96/new-thread-0103-extend-scoped-inbox-thread-api-for-contact-or-phone) | Contact-or-phone API |
| NEW-THREAD-01.04 | [SOF-97](https://linear.app/eproo/issue/SOF-97/new-thread-0104-new-conversation-ui-existing-contact-and-international) | New Conversation UI |
| NEW-THREAD-01.05 | [SOF-98](https://linear.app/eproo/issue/SOF-98/new-thread-0105-unify-openwa-recipient-resolver-across-inbox-policy) | Shared policy/dispatch recipient resolver |
| NEW-THREAD-01.06 | [SOF-99](https://linear.app/eproo/issue/SOF-99/new-thread-0106-security-concurrency-and-provider-regression-suite) | Security and regression tests |
| NEW-THREAD-01.07 | [SOF-100](https://linear.app/eproo/issue/SOF-100/new-thread-0107-test-migration-ci-and-separate-ab-acceptance) | TEST/CI and separate A/B acceptance |

All issues are in the WACRM Unified Multi-Connection Inbox project. SOF-92 is Backlog; child tasks are Todo with explicit dependency links. This is planning state, not implementation progress.

## 15. SOF-93 Gateway audit result — 2026-12-01

**Status:** source contract audited; deployed TEST Gateway/key verification blocked. SOF-93 remains In Progress and does not release SOF-94/SOF-95.

- The audited upstream OpenWA v0.34.0 contract already exposes the reverse phone-to-LID route. Reuse it; no duplicate Gateway endpoint is needed.
- The route requires OPERATOR or ADMIN, the \`contacts:read\` capability must not be blocked, any \`allowedSessions\` restriction must include the exact session, and a key with \`allowedChats\` is refused because the route is not chat-scoped.
- The response is \`{ number, lid }\`; \`lid: null\` is distinct from 400/404/409/503/timeout and never proves a recipient identity.
- Reuse the Gateway contract, not the event-specific reconciliation HTTP route or \`openwa_deferred_events\` for general CRM proof. Add a typed server-only helper to \`OpenWAClient\` in SOF-95 to preserve shape and upstream error distinctions.
- TEST currently has one OpenWA connection disconnected and one logged out, and zero \`unresolved_identity\` jobs. The actual deployed image/digest and effective key permissions remain unverified; no live provider query or data mutation was performed.
- Full source-level evidence and the precise closure gate: [SOF-93 audit report](28_SOF_93_OPENWA_REVERSE_LID_GATEWAY_AUDIT.md).

SOF-93's source review is complete, but its deployed-runtime DoD is not. Keep SOF-94 and SOF-95 behind the existing Linear dependency until the deployment/key gate is satisfied. FIX-07 / SOF-91 remains independent.

### SOF-93 runtime follow-up — 2026-12-01

The TEST dashboard currently reports OpenWA v0.32.1, and the ready WACRM connection/session is \`67ca97ea-60c8-448d-98dc-72a50f6a87dc\` / \`b4a4cc8e-c441-4ce3-bdf4-43bbd3b3e5c8\`. v0.32.1 already has the reverse phone-to-LID route and its handler requires OPERATOR or ADMIN; unlike the later v0.34.0 source, this deployed-version handler has no \`CONTACTS_READ\` decorator. See [runtime follow-up](29_SOF_93_TEST_RUNTIME_FOLLOWUP.md). Container digest and effective key role/scope remain unverified; one authorized provider query has not yet been executed. SOF-93 stays In Progress.


## 15. Execution update — 2026-12-02

### Linear status

| Issue | Status | Current evidence / remaining gate |
|---|---|---|
| SOF-95 | In Progress | Typed reverse lookup and explicit Inbox route implemented. No live lookup performed. OpenWA does not expose a separate instanceId in its current session-status contract; migration 244 supports null as an exact snapshot. Live lookup still requires separate authorization. |
| SOF-96 | Done | Contact-or-phone thread API and atomic open/reuse path remain closed. |
| SOF-97 | In Progress | International phone/new-conversation UI implemented; desktop/mobile, RTL/dark visual review and final CI remain pending. |
| SOF-98 | In Progress | Shared resolver used by policy and final dispatch; channel identity epoch guard implemented and applied to TEST. Full CI/clean Migrations replay pending. |
| SOF-99 | In Progress | Security/concurrency/provider regression suite is present; final full execution and evidence review pending. |
| SOF-100 | In Progress | Acceptance A has prior TEST evidence (new number, reuse, +/without +, concurrent opens, zero messages). Acceptance B remains separate and pending; no live lookup/send. |

### SOF-98 channel identity epoch guard

- Latest proof-path implementation commit: `4a46a3d071cd6b4944b12b5b28b7854ae8f60033`.
- Additive migrations: `243_sof_98_openwa_channel_identity_epoch_guard.sql` and `244_sof_98_openwa_null_instance_snapshot_support.sql`.
- TEST remote migration version for migration 244: `20261202161736`.
- Proofs now persist exact `channel_identity_snapshot`; v3 writer is service-role-only; v2 writer is revoked; resolver requires the stored snapshot to equal current `whatsapp_channels.identity_key`.
- Channel identity/account/provider changes close active memberships and revoke current OpenWA proofs transactionally. The verification route captures and rechecks the same snapshot around the explicit lookup.
- TEST smokes passed: proof-record ACL, schema verification, SOF-96 result RPC, SOF-94 atomic-open/lifecycle/scope-negative, NOTE-001 anonymous definer and authenticated/definer/RLS checks. Rollback-only channel-identity and nullable-instance tests verified membership/proof invalidation and full restoration. The null-instance test created/resolved a synthetic proof, changed instance_id, confirmed the old proof no longer resolved, then rolled back. Proof rows remained zero.
- TEST inventory after rollback: one OpenWA channel, one active membership, eleven historical memberships, zero proofs. The active channel identity matches connection phone identity; session ID is present; connection `instance_id` and membership `instance_snapshot` are null as expected for the current OpenWA contract. Migration 244 binds that null value exactly; it is not a readiness blocker.
- GitHub Actions has no run for proof-path implementation commit `4a46a3d071cd6b4944b12b5b28b7854ae8f60033` or SQL smoke update commit `99560de12ef38f46855ac58b35432f170183a6ea`. Prior CI #1875 on `9f8eaa591d7399076b95540d1d1972b312bc0877` predates these changes and is not evidence for them. Full CI and clean Migrations replay must run on the final HEAD before closure.
- Supabase Security Advisor shows the intentional private proof-table `rls_enabled_no_policy` INFO and pre-existing `auth_leaked_password_protection` WARN. NOTE-001 remains open; do not claim production readiness.

### Acceptance boundary

- Acceptance A and B remain independent. A's earlier TEST evidence is retained; B is not accepted.
- No new live WhatsApp reverse lookup, no message send, no blind retry, and no Production migration/settings change was performed.
- A separate authorization is still required for any live lookup or send. The null-instance snapshot is now supported; live operations remain unperformed.


## 16. Nullable OpenWA instance snapshot correction — 2026-12-02

- OpenWA session status exposes `sessionId`, `status` and `phoneIdentity`, not a separate `instanceId`; null is a valid provider state.
- Migration `244_sof_98_openwa_null_instance_snapshot_support.sql` was applied to TEST, remote version `20261202161736`.
- Guard, v3 writer and resolver use `IS NOT DISTINCT FROM` for connection, membership and proof instance snapshots. Null is accepted only when all three snapshots match exactly.
- Route/resolver unit tests now cover null instance snapshots. The SQL rollback smoke created and resolved a synthetic proof with null instance, changed the connection instance to a value, verified membership closure and stale-proof rejection, then rolled back; proof rows remained zero.
- SOF-95 no longer has a null-instance readiness blocker. Live reverse lookup remains unperformed and separately authorized.
- Full CI and clean Migrations replay still have no run on the new HEAD; do not mark CI verified or close SOF-98/SOF-99/SOF-100 on this basis.

## 17. Current evidence reconciliation — 2026-12-07

This section supersedes stale pending/implementation statements in earlier dated snapshots above. Historical entries are retained as an audit trail; use this section for the current status.

### Source of truth

- Repository: `e-proo/wacrm`
- Branch: `refactor/service-platform-v2`
- Audited HEAD: `7a200404873862bc6ffa3e336158a32be615a799`
- Supabase TEST: `pqirsnfupofhulmewakq` (`ACTIVE_HEALTHY`)
- No Production mutation, live reverse lookup, or live WhatsApp send was performed as part of this reconciliation.

### Implementation and CI evidence

- GitHub Push CI #1901 / run `47463011670`: SUCCESS on the audited HEAD.
- GitHub Pull Request CI #1902 / run `47463019236`: SUCCESS on the audited HEAD.
- GitHub Migrations #631 / run `47463019443`: SUCCESS; clean-database migration job completed.
- Each run's job completed successfully: `Lint, typecheck, test, build` for both CI runs; `Apply to a clean database` for Migrations.
- The final commit is documentation-only relative to its parent; the successful runs are nevertheless attached to this exact final HEAD.

### Current implementation assessment

- SOF-93: Done; the existing OpenWA reverse phone-to-LID Gateway contract was audited and reused. No parallel Gateway endpoint was introduced.
- SOF-94: Done; additive schema, private proof storage, atomic contact/conversation/thread opening and TEST evidence are present.
- SOF-95: The typed reverse-lookup helper, explicit Inbox verification route, CRM-derived phone, same-session/current-membership guards, typed failure outcomes and rate limit are implemented. Automated tests and CI are present. Live verification on the current TEST session has not been performed in this reconciliation; retain the issue as In Progress pending its remaining acceptance review.
- SOF-96: Done; contact-or-phone API is implemented with backward-compatible contact handling and no message/send intent on thread open.
- SOF-97: Both existing-contact and international-phone modes, explicit channel/connection selection, created/reused result and no-send behavior are present in `ScopedNewThreadDialog`. Component coverage is limited and visual acceptance (RTL/LTR, mobile/desktop, dark/light and key error/success states) is not evidenced as complete. Keep In Progress.
- SOF-98: `resolveOpenWAConversationRecipient` is shared by Inbox provider policy and final send path, with a final scope/policy recheck and recipient-scope regression coverage. Keep In Progress until the issue's complete exact-destination/idempotency/reconciliation DoD is reviewed and recorded; do not describe the shared resolver itself as still absent.
- SOF-99: Broad unit/API/SQL regression coverage exists for identity scope, proof lifecycle, membership/session/channel changes, sibling connections, null/timeout/forbidden outcomes, rate limiting, concurrency and no-send-on-open. Keep In Progress until the complete security/concurrency/provider matrix and TEST evidence are explicitly reconciled against the issue DoD.
- SOF-100: Acceptance A has prior TEST evidence recorded in Linear (new/existing phone, plus/no-plus normalization, concurrent open and no-send). Acceptance B remains open: no current-session live verification and valid proof have been accepted here, and no Provider ACK/reconciliation acceptance is claimed.

### TEST inventory observed during this audit

Read-only SQL observed:
- `whatsapp_connections`: 28
- `whatsapp_channels`: 2
- `whatsapp_channel_memberships`: 19
- `inbox_threads`: 5
- `wacrm_internal.inbox_recipient_identity_proofs`: 5

All five proof rows were expired at audit time; none were currently valid, revoked or superseded. Therefore row presence is not evidence of a currently usable recipient proof. The single current OpenWA membership matched the connection's current session and channel identity. A null instance snapshot matched null exactly and is supported by migration 244; it is not itself a readiness blocker.

The proof table has RLS enabled, no browser grants, and service-role-only table grants. Security Advisor currently reports an INFO finding for this intentionally private RLS-enabled/no-policy table and a WARN for disabled leaked-password protection. NOTE-001 remains open; this package must not be called Production ready.

### Current Linear status and closure rule

Linear remains authoritative for workflow status:
- SOF-92 In Progress
- SOF-93 Done
- SOF-94 Done
- SOF-95 In Progress
- SOF-96 Done
- SOF-97 In Progress
- SOF-98 In Progress
- SOF-99 In Progress
- SOF-100 In Progress

Do not close SOF-92 until the SOF-95 live verification decision, SOF-97 visual/component acceptance, SOF-98 resolver DoD review, SOF-99 complete regression evidence, and SOF-100 Acceptance B are resolved and recorded. CI/Migrations are verified on the audited HEAD, but CI success alone does not close live acceptance. Any live reverse lookup or WhatsApp send remains subject to a separate explicit authorization. Production remains out of scope.

## 18. SOF-97 execution update — 2026-12-07

- Execution started on `refactor/service-platform-v2`; current implementation HEAD after this update is recorded in GitHub.
- Audited the existing phone input path and found that `allowInternationalInput` was accepted by the component but was not used by its input emission handler. The component therefore did not route pasted international values through the already-tested international parser.
- Added `getInternationalPhoneInputValue` as the shared emission decision: international parsing is enabled only for callers opting into `allowInternationalInput`; existing callers retain selected-country national parsing. When enabled, a valid explicit international value updates the selected country and emits the parsed E.164 value.
- Added unit coverage for explicit international paste/country selection, matching unprefixed calling code, and backward-compatible default behavior.
- Expanded the existing `ScopedNewThreadDialog` server-rendered contract test to assert recipient-mode accessibility semantics, explicit channel selection, and the no-send/no-verification-on-open boundary.
- Files changed:
  - `src/components/ui/international-phone-input.tsx`
  - `src/components/ui/international-phone-input.test.ts`
  - `src/components/inbox/scoped-new-thread-dialog.test.tsx`
- Commits:
  - `f48e08e07030411900f994072a7a28668e418d85` — wire international phone paste parsing
  - `a4ce47ab2a1a979c9804cbb80dd8374386116b6f` — cover phone input emission
  - `db6072fc454bdb7b0f01677ca562e75fc23508bc` — assert dialog accessibility contract
- Verification boundary: source changes are committed, but local Vitest execution, GitHub CI on the new HEAD, and visual browser acceptance have not yet been evidenced. Do not mark SOF-97 Done yet.
- Visual acceptance still required: RTL/LTR, mobile/desktop, dark/light, keyboard/focus, loading/error/success, contact/phone mode interaction, and confirmation that open-only behavior never creates a message/send intent. No live WhatsApp lookup/send and no Production changes were performed.


## 19. SOF-97 local verification and UI acceptance — 2026-12-08

### Exact source state

- Branch: `refactor/service-platform-v2`
- HEAD at this reconciliation: `8c8c812beb3b5833c2a8411e4a252580c92cb92d`
- Phone input and Arabic/English copy updates are included on this HEAD:
  - `7b4f3d2a46971e519dc420ae028f605b5f3bddda` — local-only phone placeholder
  - `04ed72d056b62bf89bce1b115bb922a83073d30c` — Arabic country-first/local-number copy
  - `8c8c812beb3b5833c2a8411e4a252580c92cb92d` — English country-first/local-number copy

### User-run verification

The user pulled this exact branch update on the Windows development machine and reported:

- Focused Vitest: 3 files passed, 15 tests passed:
  - `src/components/ui/international-phone-input.test.ts`
  - `src/components/inbox/scoped-new-thread-dialog.test.tsx`
  - `src/lib/inbox/new-thread-model.test.ts`
- `npm run typecheck`: passed with no TypeScript errors.
- The supplied RTL Arabic dark-theme screenshot confirms the country selector visibly owns the calling code (`YE +967`), the phone field prompts for local digits only, and the helper text explains country-first entry while retaining explicit international paste support.
- This is local user-run evidence, not GitHub Actions evidence. GitHub Actions push and pull_request queries for this exact HEAD returned no runs; combined commit status has no checks.

### Acceptance decision

- SOF-97 is accepted for its scoped UI implementation and local verification: country-first local number entry, optional international paste detection, selected-country E.164 normalization, explicit channel/connection controls, existing-contact/new-number modes, and open-without-send boundary.
- The supplied screenshot is a visual review of the Arabic RTL dark-theme default dialog state. It does not independently evidence every dynamic state (loading/error/success), a populated ready channel/connection selection, or all LTR/light/desktop variants. Those are retained as broader package regression/acceptance observations rather than represented as tested by this screenshot.
- Status may move to Done for the SOF-97 implementation task, but this does not close SOF-92, does not certify full visual matrix or CI on this HEAD, and does not imply TEST/live/production acceptance.
- No live reverse lookup, WhatsApp send, TEST mutation, or Production change was performed in this SOF-97 closeout.

### Next execution focus

Proceed to SOF-98 review: verify that policy preview and final dispatch consume the same exact recipient under the same account/thread/channel/connection/membership scope; review unresolved-LID fail-closed behavior, idempotency reservation and ambiguous-outcome reconciliation. Keep SOF-98 In Progress until its complete DoD and relevant tests/CI/TEST evidence are reconciled.


## SOF-98 source audit reconciliation — 2026-12-08

**Audited branch HEAD before this documentation update:** `63e345edabe352204f37403090ae31ae52f8f355`.

### Shared resolver and exact route

- `src/lib/whatsapp/transport/openwa/recipient.ts` exports the single `resolveOpenWAConversationRecipient` contract. Both `evaluateInboxPolicy` and `resolveOpenWARecipientForDispatch` call it; no parallel resolver was found.
- Policy preview is invoked by `src/app/api/inbox/threads/[threadId]/capabilities/route.ts` using `supabaseAdmin()`. Final scoped dispatch passes the explicit Inbox `channelId/membershipId/threadId` and a privileged client for service-role-only channel, membership and ingress-provenance rows. The ordinary caller-scoped client continues to read the account-scoped conversation, contact and message history.
- The dispatch path rejects a resolved recipient that differs from the reserved scoped Inbox recipient. It then calls `assertInboxSendPolicy` before reservation and again at the provider boundary after reservation; the second pass rechecks current conversation/channel/connection/membership/recipient/policy and does not charge the capacity reservation twice.
- OpenWA adapter invokes `beforeProviderDispatch` immediately before the gateway call. This is the final policy/intent fence, not merely a UI preview check.

### Fail-closed and identity epoch evidence

- Current ingress can be used only with exact account/conversation/thread/channel/connection/membership provenance and a valid one-to-one native JID.
- Historical LID requires the current proof RPC bound to account/contact/channel/connection/membership, keyed current-phone fingerprint, session snapshot, nullable instance snapshot and channel identity snapshot.
- An inbound identity without current provenance/proof is denied. Cold phone fallback is allowed only when there is no inbound history on the selected, sibling or legacy-unscoped route.
- Session/instance and channel own-number identity changes invalidate membership/proof. Migrations 242–244 are additive; prior execution notes record TEST application and rollback-only SQL smoke evidence. No applied migration was edited.
- Service-role-only reads are routed through the privileged client with account and exact route filters; no browser grants/RLS relaxation was introduced by the resolver path.

### Idempotency and ambiguous outcome

- Scoped sends reserve the message/intent before provider dispatch. `inbox_begin_action_dispatch` permits one dispatch marker; it rejects an already-started intent and binds the reservation to the exact recipient and route.
- The OpenWA adapter requires a stable idempotency key. The HTTP client maps send timeout, malformed response, network failure, 409 and 5xx to `ambiguous_outcome`; it does not automatically retry the send.
- The current OpenWA gateway contract does not expose a lookup by Idempotency-Key. `reconcileOutbound` therefore reports an ambiguous outcome requiring operator reconciliation rather than treating a missing lookup as proof of failure. The send path preserves the reservation for reconciliation and does not blindly resend.
- Existing tests cover scoped intent single-dispatch/blocked-vs-uncertain behavior, the shared resolver's fail-closed branches, recipient scope passed by final dispatch, and the OpenWA client's no-retry ambiguous handling. The tests are complementary; they are not a single end-to-end assertion spanning preview response through provider invocation.

### Review conclusion and remaining gate

**Source implementation review: PASS.** The resolver/policy/dispatch contract, identity fail-closed behavior, final policy fence, reservation and ambiguous-outcome behavior meet the source-level SOF-98 intent. No additional runtime code change was justified by this audit.

**SOF-98 remains In Progress / not closed.** At audited HEAD `63e345edabe352204f37403090ae31ae52f8f355`, GitHub reports no push or pull-request Actions run and commit status has zero checks (`pending`). Focused SOF-98 tests, full CI and clean Migrations replay have not been executed/verified on this exact HEAD. Existing CI results on older commits do not transfer. The user's recent local run covered only the three SOF-97 suites plus typecheck, not SOF-98's full test set.

No live reverse-LID lookup, additional WhatsApp send, TEST mutation or Production change was performed during this audit. Live acceptance remains under its separate authorization gate; this review does not claim Production readiness.


## SOF-98 local verification and closure — 2026-12-08

**Verified implementation HEAD:** `bb96c0c6c532efe4b7d64ab8b68676004c7efdcc` (the user's Windows working tree fast-forwarded to this exact branch tip before running the checks).

### User-provided local verification

- Focused SOF-98 Vitest suites: **7 files passed, 107 tests passed**:
  - `recipient.test.ts`
  - `provider-policy.test.ts`
  - `send-message-recipient-scope.test.ts`
  - `send-message.test.ts`
  - `scoped-action-route.test.ts`
  - `client.test.ts`
  - `inbox-send-privilege.source.test.ts`
- `npm run typecheck`: passed (`tsc --noEmit`, no diagnostics shown).
- `npm run lint`: completed with **0 errors and 91 warnings**. Warnings include pre-existing project-wide unused-variable/React Hook/image warnings; two warnings remain in `scoped-new-thread-dialog.tsx` and were not part of SOF-98 runtime changes.

### Closure decision

**SOF-98: implementation complete + source audit PASS + focused local TEST verified.** DoD is met: one shared resolver contract, exact recipient revalidation at final dispatch, fail-closed unresolved identity behavior, and idempotency/ambiguous-outcome regression coverage.

GitHub Actions verification remains **not evidenced** on this HEAD: no push/PR workflow run was returned and commit status had zero checks (`pending`). This is recorded separately and is not represented as CI passed. No schema migration was introduced by SOF-98, so no new migration replay was required for this task.

SOF-98 is closed in Linear. The next task is **SOF-99 — Security, concurrency and provider regression suite**. No live Reverse-LID lookup, WhatsApp send, TEST mutation or Production change was performed.
