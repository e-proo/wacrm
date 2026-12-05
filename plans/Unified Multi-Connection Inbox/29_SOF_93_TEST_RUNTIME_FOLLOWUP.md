# SOF-93 — TEST runtime follow-up

**Checked:** 2026-12-01  
**WACRM branch HEAD before this documentation update:** \`b3fe4fbac38fd9b5214788dacb884e450fbce6f1\`  
**Scope:** TEST only. No Production access or mutation.

## 1. Current deployment evidence

The authenticated OpenWA dashboard tab for \`https://openwa.eplu.cloud/sessions\` visibly reports **OpenWA v0.32.1**. This is direct UI evidence of the running application's self-reported package version, but it is not a Docker image digest or registry provenance attestation. The deployed container image tag/digest remains unverified.

The exact upstream release source was checked at tag \`v0.32.1\`, commit \`0bf6740b7c51f29a2389739e9cc7a8da0cfd0b2b\`.

### Important correction to the initial SOF-93 assumption

The earlier review used OpenWA v0.34.0 as its upstream contract reference. The deployed dashboard reports v0.32.1, so the contract and permission requirements must be evaluated against v0.32.1 for this TEST connection.

The v0.32.1 source already contains:

- \`GET /api/sessions/:sessionId/contacts/:number/lid\`
- response exactly \`{ number, lid }\`
- \`@RequireRole(ApiKeyRole.OPERATOR)\` on \`getContactLid\`
- no \`CONTACTS_READ\` capability decorator on this handler in v0.32.1
- no \`@ChatScoped\` marker, so a key carrying \`allowedChats\` is denied by the guard's default-deny chat-scope rule
- \`allowedSessions\` is enforced against the exact \`:sessionId\` route parameter

The v0.32.1 E2E suite verifies VIEWER=403, chat-restricted OPERATOR=403, unrestricted OPERATOR=200, \`lid:null\` as HTTP 200, invalid LID/group IDs as 400, and unanswered WhatsApp lookup as 503.

Sources:
- [v0.32.1 contact controller](https://github.com/rmyndharis/OpenWA/blob/v0.32.1/src/modules/contact/contact.controller.ts)
- [v0.32.1 role coverage](https://github.com/rmyndharis/OpenWA/blob/v0.32.1/src/modules/auth/role-coverage.spec.ts)
- [v0.32.1 LID HTTP E2E test](https://github.com/rmyndharis/OpenWA/blob/v0.32.1/test/contact-lid-role.e2e-spec.ts)
- [v0.32.1 API key guard](https://github.com/rmyndharis/OpenWA/blob/v0.32.1/src/modules/auth/guards/api-key.guard.ts)

**Permission requirement for the deployed TEST release:** OPERATOR or ADMIN; the v0.32.1 LID route does not require \`CONTACTS_READ\`. The previous v0.34.0-only capability note must not be applied to this deployed version.

## 2. Current TEST connection and session evidence

A fresh read-only query of \`wacrm test\` project \`pqirsnfupofhulmewakq\` returned the following non-archived OpenWA connection:

| Field | Observed value |
|---|---|
| Connection | \`67ca97ea-60c8-448d-98dc-72a50f6a87dc\` |
| Display name | WhatsApp Web eplu |
| Provider | \`openwa\` |
| Status | \`ready\` |
| Session ID | \`b4a4cc8e-c441-4ce3-bdf4-43bbd3b3e5c8\` |
| Engine | \`whatsapp-web.js\` |
| Phone identity | \`967782666182\` |
| Connected at | \`2026-12-01 17:34:01.468+00\` |
| Credential record | Present; API key and webhook secret are encrypted at rest |

The OpenWA dashboard independently shows the same WACRM-generated session name, the same phone identity, and session status **متصل** (connected). Its visible session ID is truncated in the UI but begins with the same session UUID prefix.

This supersedes the earlier connection-state snapshot in report 28: a TEST connection is now ready/connected. Do not use the stale disconnected/logged_out-only observation as the current state.

The WACRM credential metadata identifies the Gateway base URL as \`https://openwa.eplu.cloud\`. The encrypted API key itself was not selected, decrypted, logged, or exposed.

## 3. What is verified and what is not

| Gate | Result |
|---|---|
| TEST target | Confirmed: \`wacrm test\` Supabase project |
| Gateway URL linked to the ready connection | Confirmed from credential metadata |
| Running application version | UI reports v0.32.1 |
| v0.32.1 source contains reverse phone-to-LID route | Confirmed |
| v0.32.1 route response and role | Confirmed from source and E2E test |
| TEST OpenWA connection ready | Confirmed in DB and dashboard |
| Container image digest / immutable deployment provenance | Not verified |
| Effective role of the encrypted API key used by this WACRM connection | Not verified |
| Exact \`allowedSessions\` and \`allowedChats\` values of that key | Not verified |
| One controlled live reverse-LID lookup | Not executed in this run |

The current chat-mode browser connection exposes read-only tab inspection only; it does not provide navigation or click/type actions to inspect the OpenWA API Keys page or invoke the one-number lookup from the authenticated dashboard. No Hostinger SSH/MCP operation is connected in this session. Therefore the encrypted key's effective role/scope and the live provider response cannot be asserted from current evidence.

The user has now explicitly authorized proceeding with the bounded TEST work. This authorization does not justify exposing the secret or bypassing the missing authenticated execution surface.

## 4. Exact next actions to finish the gate

1. In the authenticated OpenWA dashboard, inspect the API key used by WACRM (match it by the connection's credential/key label or safe prefix only). Record only key name, role, active/revoked state, allowed session scope, and whether an \`allowedChats\` restriction exists. Never copy the key value.
2. Confirm the immutable Docker image tag/digest from the TEST host's running container metadata. Do not restart, pull, recreate or update the container merely to inspect it.
3. Using the same encrypted WACRM connection credential and the ready session above, issue **one** request only to the existing reverse-LID route for the single recipient explicitly selected for this test. Do not perform a number-check, bulk query, send, message, or contact write as part of this proof.
4. Record only redacted request metadata, HTTP status, response shape, and whether \`lid\` is null or a valid \`@lid\`. Do not put the phone number, LID, API key, webhook secret or full provider payload in logs or Linear.
5. If the response is 200 with a valid LID, confirm it is the expected native LID from the already available same-session evidence before claiming an identity match. A \`lid:null\` result is a valid negative lookup but does not prove an identity. 400/401/403/404/409/503/timeout remains a failure or inconclusive result, never a negative identity proof.

## 5. SOF-93 status

The deployed route and current ready TEST session are now verified. SOF-93 remains **In Progress** because the deployed container digest, effective key role/scope and the explicitly authorized single provider lookup are not yet evidenced.

No database writes, migrations, session restarts, key changes, container changes, CRM writes, messages or Production operations were performed.


## 6. Follow-up recheck — 2026-12-01 17:53 UTC

- Current WACRM branch HEAD was re-read from GitHub before this follow-up: `068e2fdc05d244a57c9534247c34c2a3b81e2e0a`.
- Supabase project `wacrm test` was independently confirmed ACTIVE_HEALTHY. A read-only, connection-ID-scoped query still returns the same OpenWA connection as `ready`, with session ID unchanged and DB `updated_at/connected_at` at approximately 17:34 UTC.
- The already-open OpenWA dashboard tab's readable page snapshot displays the session as **غير متصل** and a disconnect notice. However, the tab was last opened at 17:36 UTC and this chat-mode browser surface cannot refresh or navigate it. Treat this as a stale/unrefreshed UI observation, not a fresh provider health check. The DB-ready state and the UI-disconnected snapshot are therefore a state discrepancy requiring a fresh authenticated dashboard refresh in Work mode before any live lookup.
- Hostinger hPanel is signed in and shows the VPS overview and its Web Console entry, but the available browser surface cannot open the console or execute commands. No SSH/Hostinger MCP operation is available in this session. No container metadata or immutable image digest was read.
- The OpenWA dashboard navigation exposes an API Keys page, but this session cannot navigate to it. The effective key role, active/revoked state, `allowedSessions`, and `allowedChats` remain unverified. No credential ciphertext was selected or decrypted.
- **No reverse-LID request was sent.** Because the current session's live connected state and the effective key scope could not be freshly established, the one-request preconditions are not met. No phone number was queried, no message was sent, and no database or session mutation occurred.
- SOF-93 remains **In Progress**. The next action still requires interactive browser control (Work mode) to refresh the dashboard, inspect key metadata without revealing the value, and verify the live container image metadata without restarting it. Only after the session is freshly confirmed connected and the key is confirmed OPERATOR/ADMIN with the exact session allowed and no `allowedChats` restriction should the single explicitly authorized lookup run.


## 7. Owner-provided runtime update — 2026-12-01

- The owner reports that the TEST OpenWA session is currently connected, the API key is active with `ADMIN` role, and the running Gateway/container version is `v0.32.1`.
- This owner-provided update supersedes the stale dashboard snapshot in §6 for operational coordination; it is recorded as user-reported evidence, not an independently refreshed dashboard capture in this tool session.
- The exact API-key `allowedSessions` and `allowedChats` settings are still not evidenced. ADMIN satisfies the v0.32.1 role requirement, but it does not by itself prove the session/chat scope.
- The immutable Docker image digest is still not evidenced; the reported application version is not a substitute for container image metadata.
- The single LID lookup has not been executed. The prior authorization is bounded to one TEST lookup, but no explicit target recipient number was recorded in the available task context. Do not substitute the connection's own phone identity for the recipient under test.
- Current execution surface still has no Hostinger shell/SSH and no interactive browser actions; do not claim to have inspected key scope, image digest, or called the provider.
- SOF-93 remains **In Progress**. No LID request, message, DB write, key change, container restart, session mutation, or Production operation was performed.


## 8. Test recipient and owner confirmation — 2026-12-01

- The owner supplied one explicit TEST reverse-LID recipient for the bounded lookup. The full phone number is intentionally omitted from repository and Linear records to minimize personal-data exposure.
- The owner reconfirmed the TEST session is connected and the API key is active with `ADMIN` role; the Gateway application reports `v0.32.1`.
- `ADMIN` satisfies the v0.32.1 role gate. The exact key scope still matters: the selected session must be allowed if `allowedSessions` is configured, and the key must not carry an `allowedChats` restriction because this endpoint is not chat-scoped.
- The single lookup remains **not executed** from this assistant session: available connected tools have no authenticated HTTP request capability to the private Gateway, no interactive browser controls, and no Hostinger shell/SSH. No attempt was made through an unrelated route or by decrypting the stored key.
- Docker image digest remains unverified; `v0.32.1` is the reported application version, not immutable image provenance.
- SOF-93 remains **In Progress** until the one-request HTTP result and immutable image digest are recorded. No message, DB write, session/key change, container restart, or Production operation occurred.


## 9. Owner-executed TEST runtime verification — 2026-12-01 18:21 UTC

The owner executed the bounded read-only checks on the Hostinger TEST host and supplied the terminal output.

### Reverse-LID lookup

- Request: one `GET /api/sessions/:sessionId/contacts/:number/lid` against the already identified TEST session and one explicitly selected test recipient.
- HTTP result: **200 OK**.
- Response shape: `{ "number": "...", "lid": "..." }`.
- The returned `lid` was non-null and had the expected native `@lid` form.
- The request completed using the active `ADMIN` key reported by the owner. This is end-to-end evidence that the key's effective authorization permitted the route for this session; the route did not reject the request on role/session/chat-scope checks.
- The phone number and returned LID are intentionally redacted from this report and Linear.
- Request ID: `27e32684-5f48-4b37-bd50-86e5dc9f572c`.

This verifies that the deployed v0.32.1 reverse-LID contract is callable and returns a concrete LID for the selected TEST recipient. It does not, by itself, establish identity equality with any separate CRM/contact record; no CRM identity binding or write was performed.

### Running container image identity

- Container: `openwa-api`.
- Container ID: `3b129879461a2d4ed3616724668052e6244c455ef88192abb41eade8f37f246f`.
- Configured image tag: `openwaeplucloud-openwa-api:latest`.
- Docker image ID: `sha256:6e739c436d08e7d1454027d2005c68cfbeffa3f56f7a1ac87ae2706d0064f13d`.
- Docker RepoDigest: `openwaeplucloud-openwa-api@sha256:6e739c436d08e7d1454027d2005c68cfbeffa3f56f7a1ac87ae2706d0064f13d`.
- The owner separately confirmed the running application version is `v0.32.1`.
- The inspect commands were read-only; no pull, restart, recreate, or image mutation occurred. The digest identifies the locally inspected image content; no separate registry provenance/signature attestation was requested or established.

### Gate outcome

| Gate | Result |
|---|---|
| TEST Gateway/session ready | Verified by owner confirmation and successful request |
| v0.32.1 reverse-LID route | Verified by HTTP 200 |
| Effective API-key authorization for the selected session | Verified by successful authenticated request; owner reports active ADMIN key |
| One controlled reverse-LID lookup | **Passed** — non-null native `@lid` returned |
| Running container immutable image digest | Captured from `docker image inspect` |
| CI for WACRM documentation evidence commit | **Success** — workflow run 1847 |
| Production changes | None |
| Messages sent / CRM writes / session or key changes / container restart | None |

The configured key-scope values were not separately exported or copied. The successful authenticated request proves the effective permission path for this exact route/session without exposing key material. No secrets, full recipient number, or LID value are retained here.

**SOF-93 TEST runtime gate: COMPLETE.** This closes the bounded audit/reuse gate only; it is not a production rollout or live-acceptance claim. SOF-94 and SOF-95 may now proceed subject to their own dependencies and DoD.
