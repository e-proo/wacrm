# SOF-93 — OpenWA reverse phone-to-LID contract audit

**Audit date:** 2026-12-01  
**Work package:** NEW-THREAD-01.00 / Linear SOF-93  
**WACRM source of truth:** \`refactor/service-platform-v2\` at \`8442ba7e231992db639f20ba6957c019a7de3646\`  
**Result:** Source-contract audit complete. TEST deployment/key verification remains blocked. SOF-93 must remain In Progress, not Done.

## 1. Decision

1. Reuse the existing OpenWA Gateway reverse lookup: \`GET /api/sessions/{sessionId}/contacts/{number}/lid\`.
2. Do not add a second OpenWA Gateway endpoint. The contract exists in the upstream release audited below.
3. Reuse the Gateway contract and connection-scoped WACRM transport, but **do not reuse the current deferred-reconciliation HTTP route or \`openwa_deferred_events\` as a general CRM identity-proof API/table**.
4. Add a typed server-side helper around this existing Gateway route in WACRM's \`OpenWAClient\` as part of SOF-95. Do not implement the Inbox lookup in SOF-93.
5. Do not perform bulk lookups or a live provider lookup as part of this audit. No live Gateway request, TEST write, or Production operation was performed.

## 2. Upstream contract snapshot

The audit pinned the OpenWA repository's \`v0.34.0\` release tag, package version \`0.34.0\`, tag commit \`89ef2e3add08c36928d85bc4db9c5095858ed1a0\` (published 2026-12-01). This is the audited upstream source, **not evidence of the image currently deployed for WACRM TEST**.

Sources:

- [OpenWA v0.34.0 contact controller](https://github.com/rmyndharis/OpenWA/blob/v0.34.0/src/modules/contact/contact.controller.ts)
- [OpenWA v0.34.0 response DTO](https://github.com/rmyndharis/OpenWA/blob/v0.34.0/src/modules/contact/dto/contact-response.dto.ts)
- [OpenWA role coverage](https://github.com/rmyndharis/OpenWA/blob/v0.34.0/src/modules/auth/role-coverage.spec.ts)
- [OpenWA HTTP role/contract E2E test](https://github.com/rmyndharis/OpenWA/blob/v0.34.0/test/contact-lid-role.e2e-spec.ts)
- [whatsapp-web.js LID adapter tests](https://github.com/rmyndharis/OpenWA/blob/v0.34.0/src/engine/adapters/wwebjs-contact-lid.spec.ts)
- [Baileys LID adapter tests](https://github.com/rmyndharis/OpenWA/blob/v0.34.0/src/engine/adapters/baileys-contact-lid.spec.ts)

The controller prefix is \`sessions/:sessionId/contacts\` and its handler is \`GET :number/lid\`; the Gateway's API prefix makes the full route above. The handler returns exactly:

- \`number\`: the number as supplied in the path.
- \`lid\`: a privacy ID such as \`12345678901234@lid\`, or \`null\`.

The v0.34.0 handler and \`ContactLidResponseDto\` do **not** return a \`hasLid\` field. Do not build a client contract around \`hasLid\`.

The route does not send a WhatsApp message and the Gateway says it stores nothing from this lookup. It is nevertheless not guaranteed to be a local/cache-only read: whatsapp-web.js can query WhatsApp when the page does not know the mapping, and Baileys performs a USync LID query. The upstream role-coverage tests explicitly classify this as an outbound query about a third party and place it at OPERATOR. Bulk queries can risk the linked account.

A \`lid: null\` answer means WhatsApp has no LID mapping available for that phone; an unregistered number can produce the same result. It is not an identity proof and must not be promoted to a successful match. OpenWA documents \`contacts/check/{number}\` as the separate way to distinguish registration state; that is another provider lookup and is not part of this audit or the planned one-number proof by default.

## 3. Contract and error matrix

| Gateway result | Meaning | WACRM handling |
|---|---|---|
| HTTP 200, \`lid\` is a valid \`@lid\` | Gateway returned the candidate LID for this phone on this session | Still only a candidate. Compare exactly against the expected native LID and bind it to the same account, connection and session before storing proof. |
| HTTP 200, \`lid: null\` | No LID mapping is available; this can also be an unregistered phone | A valid negative lookup result, not a timeout and not identity proof. Do not infer an LID from the phone digits. |
| HTTP 400 | The session is not started, or the path value is not a phone number (for example, a privacy LID, group or channel ID) | Input/session problem. Never coerce this to \`lid: null\`. |
| HTTP 401 / 403 | Invalid API key or a role, capability or scope denial | Configuration/authorization failure. Never retry as a no-match. |
| HTTP 404 | Not documented by this LID handler as the no-mapping result | Treat as route/session/resource compatibility failure until the deployed Gateway identifies the cause. Never coerce to \`lid: null\`. |
| HTTP 409 | Engine/session is not ready | Transient readiness failure. Recheck readiness before a later controlled attempt. |
| HTTP 503 | WhatsApp did not answer; the engine could not establish a lookup result | Inconclusive provider failure. Back off; do not record a negative mapping. |
| Timeout, connection loss or malformed response | No trustworthy answer was received | Keep recipient unverified. Do not fall back to LID digits and do not dispatch a send. |

The Gateway controller explicitly documents 400, 409 and 503 separately from the successful \`lid: null\` response. Its LID route does not document 404 as an absence result. The upstream E2E test pins \`lid: null\` as HTTP 200 and an unanswered lookup as HTTP 503, so these cases must remain distinct.

## 4. API key authorization contract

The audited Gateway code requires all of the following:

- \`@RequireRole(ApiKeyRole.OPERATOR)\`. The role hierarchy is VIEWER < OPERATOR < ADMIN, so OPERATOR and ADMIN are accepted; VIEWER is refused.
- \`@Capability(ApiKeyCapability.CONTACTS_READ)\`, whose capability value is \`contacts:read\`.
- In this OpenWA release, \`deniedPermissions\` is a **capability blocklist**, not an allowlist. A key is usable for this route only when it is not blocked from \`contacts:read\`; the name of the capability must not be interpreted as a separate positive grant.
- If the key has an \`allowedSessions\` scope, it must include the exact selected session ID.
- The route deliberately has no \`@ChatScoped\` marker. A key restricted by \`allowedChats\` is denied by the chat-scope default-deny guard, even if the requested phone appears in that chat list.

The upstream E2E test checks that a VIEWER key is refused with 403, a chat-restricted OPERATOR key is refused with 403, and an unrestricted OPERATOR key can call the route. The current encrypted WACRM TEST Gateway credential's actual role, blocked-capability list and session scope could not be inspected safely or verified against a live Gateway in this audit.

## 5. WACRM implementation review

Reviewed at the WACRM audit HEAD:

- \`src/lib/whatsapp/transport/openwa/client.ts\`
- \`src/lib/whatsapp/transport/openwa/sender-phone.ts\`
- \`src/lib/whatsapp/transport/openwa/deferred-worker.ts\`
- \`src/app/api/whatsapp/connections/openwa/[connectionId]/reconciliation/route.ts\`
- \`src/app/api/whatsapp/connections/openwa/[connectionId]/reconciliation/route.test.ts\`
- \`supabase/migrations/180_openwa_verified_lid_and_retention.sql\`

Findings:

1. \`OpenWAClient\` currently exposes generic \`request<T>()\`; it has no typed \`lookupContactLid\` / \`getContactLid\` helper. The current reverse calls use raw generic responses and then read \`.lid\`.
2. \`deferred-worker.ts\` uses the reverse phone-to-LID path and requires exact equality between the returned LID and the deferred event's native LID. It revalidates the verified phone against the same session within the 24-hour proof window before continuing through the normal inbound pipeline.
3. \`sender-phone.ts\` uses the opposite direction, LID-to-phone (\`/contacts/{lid}/phone\`), to hydrate an inbound sender. This is not a substitute for the reverse phone-to-LID contract.
4. The existing reconciliation route is an admin-only, TEST-only event-review operation. It selects one \`unresolved_identity\` job scoped to the same account and connection, requires the original connection to be ready/connected with matching session ID, own-phone identity and instance ID, queries that same session, and accepts only an exact LID match. It writes verification metadata back to that deferred event and returns a queued result; it is not a general recipient lookup API.
5. The reconciliation route's broad outer catch maps downstream errors to a 403 admin-access response. That is not a suitable provider error contract for a reusable Inbox lookup and is another reason not to expose/reuse this route as a generic CRM API.
6. Migration 180 stores \`verified_phone\`, \`verification_source\` and \`verified_at\` on \`openwa_deferred_events\`. That table represents durable signed-provider events, their native message/chat IDs, normalized payload, attempts, lease state, retry lifecycle and retention. It is not a CRM recipient-proof registry. Creating synthetic deferred events to hold phone lookups would contaminate the ingress audit trail and violate the table's event semantics.

### Typed helper decision

A typed helper is required before the Inbox flow consumes the reverse lookup. Implement it in WACRM under SOF-95, using the existing connection-scoped OpenWA client and existing Gateway route; **do not add a Gateway endpoint**.

The helper should:

- Accept a normalized international phone and the exact session ID, encode the path segment safely, and validate the returned \`{number, lid}\` shape.
- Preserve a discriminated result/error distinction for \`lid: null\`, 400, 404, 409, 503, authorization failures, timeout and malformed JSON.
- Avoid flattening upstream 409 into a generic connection restriction. Today WACRM's generic HTTP mapper classifies 404 as \`invalid_request\` and 409 as \`connection_restricted\`, while 5xx and read timeouts become retryable provider failures. The typed wrapper must preserve enough safe status/code information for the LID caller to distinguish engine-not-ready from a genuine restriction and route-unsupported from no mapping.
- Keep the credential server-side; no key, raw Gateway error body or private Gateway URL is returned to the browser or logs.
- Be used by the same-session proof flow only. Enforce one-number/manual or otherwise explicitly bounded lookup, throttling/backoff and exact connection/session membership; never run bulk lookups.

## 6. TEST and CI evidence inspected

Read-only inspection of the connected Supabase project named **wacrm test** (project ref \`pqirsnfupofhulmewakq\`) found:

- Migration ledger includes \`20261117015956 / openwa_durable_identity_and_ack_recovery\` (NOTE-017), \`20261117020829 / openwa_verified_lid_and_retention\` (NOTE-018), and later \`20261126164121 / 229_openwa_durable_signed_intake\`.
- \`public.openwa_deferred_events\` has RLS enabled. The read-only privilege check returned \`anon SELECT=false\`, \`authenticated SELECT=false\`, \`service_role SELECT=true\`. This statement is limited to the SELECT privileges checked; it is not a full CRUD/grant audit.
- Non-archived connection counts: \`meta_cloud / connected = 1\`; \`openwa / disconnected = 1\`; \`openwa / logged_out = 1\`. There is no OpenWA connection in ready/connected state for a live same-session verification.
- Current \`openwa_deferred_events\` inventory contains zero \`unresolved_identity\` records. The 59 sampled event-ledger rows are \`unmatched_status\` ACK events (34 pending, 23 closed_unverified, 2 closed_archive_observed); they are not LID identity jobs and must not be repurposed for this test.

WACRM CI at the audit HEAD completed successfully: [CI run 46699655276](https://github.com/e-proo/wacrm/actions/runs/46699655276), commit \`8442ba7e231992db639f20ba6957c019a7de3646\`, job **Lint, typecheck, test, build** = success. The latest successful Migrations workflow inspected was [run 46687836608](https://github.com/e-proo/wacrm/actions/runs/46687836608) at \`7d1987d41aa630e4f1902be42547b0fc65d36c92\`; the commits from that point to the audit HEAD changed documentation only, and the TEST ledger independently confirms migrations 179 and 180 are present.

The upstream unit/E2E test files were inspected for contract coverage; this audit did not claim that the upstream test suite was executed or that a live Gateway was accepted.

## 7. Remaining blocker and closure gate

**Blocked item:** the actual TEST Gateway deployment image/tag/digest and the active TEST API key's effective role/capability/scope could not be verified from the WACRM repository or the current TEST database state. No OpenWA connection is ready/connected, and there is no unresolved-identity event available for a safe end-to-end proof.

To close SOF-93, obtain read-only evidence of the TEST Gateway image/version and its session/key configuration, bring one intended TEST OpenWA connection to ready/connected without disturbing or deleting its session, and obtain separate explicit authorization before issuing at most one controlled provider lookup. Capture only redacted metadata and the response status/shape; never capture the API key. Do not perform a bulk lookup.

Until this gate is met:

- SOF-93 remains **In Progress**, not Done.
- SOF-94 and SOF-95 remain behind their existing SOF-93 dependency.
- No Inbox lookup, new Gateway endpoint, proof-table migration, CRM write, live provider query or Production change is authorized by this audit.
- FIX-07 / SOF-91 remains independent and unchanged.

## Runtime follow-up

The live TEST follow-up and corrections are recorded in [29_SOF_93_TEST_RUNTIME_FOLLOWUP.md](29_SOF_93_TEST_RUNTIME_FOLLOWUP.md). In particular, the dashboard reports v0.32.1 (not v0.34.0), the v0.32.1 route requires OPERATOR/ADMIN without a CONTACTS_READ decorator, and a WACRM connection is now ready/connected. The earlier disconnected-only snapshot is superseded. The effective key role/scope, immutable image digest and one controlled lookup remain pending.
