# OpenWA internal manual-send policy (TEST only)

This procedure prepares a versioned test release, **not a Product/Legal approval for Production**. No migration seeds the policy and opening the UI cannot publish or accept a policy. Existing test databases use the shared test registry; no setting is named for an individual database.

## Before publication

- Independently verify the target is dedicated TEST, not Production, and that only a dedicated, owner-controlled test recipient will be explicitly admitted for manual Pilot on the desired connection. Keep background workers and automated delivery off. Do not point a shared live session at a disposable test installation.
- Review the complete bilingual text in [test-operational-policy.ts](../../src/lib/whatsapp/transport/openwa/test-operational-policy.ts). Record the actual signed-off internal review reference. It must not claim compliance/production approval.
- Internal test version: `openwa-internal-test-v1`. Expected bilingual SHA-256: `a4b9740c41989316fc0f30093b096b1e716a86c240287e045f93824af5f294f9`. An edit needs a new version, digest and review; do not alter accepted wording in place.

An authorized database operator can then publish this exact version and digest in the TEST project's existing `whatsapp_openwa_policy_versions` register using the real approval reference. Do not replace a different current version. The app does not grant table writes to a browser or its service role. An unknown version, missing registry row or mismatched digest leaves the candidate a preview, with acceptance unavailable. A copied internal version on an unregistered deployment cannot permit dispatch, even with the Production release flag configured.

## Owner acceptance and session activation

1. Use the existing server-wide `WACRM_W07_CONTROL_WRITES_ENABLED=true` for the controlled TEST UI; do not set a production-release flag for a test.
2. In WhatsApp settings → Governance, the owner clicks **Review and enable policy**, reads the published wording, checks the acknowledgement, and confirms. This records a decision; it does not write or resume queues, approve a recipient, or request/activate a connection.
3. Activate one verified connection separately. Manual dispatch checks the current decision, its audited event, the exact session, and a matching unexpired manual Pilot recipient admission even if the general Pilot switch is off. The scoped Inbox and existing pause, cap, and suppression checks continue to apply. The internal version rejects task, API, automated and broadcast sends independently of worker settings.
4. **Disable sending policy** withdraws consent and blocks new OpenWA traffic governed by this decision. The historic session request remains auditable but becomes ineffective; any request already started needs separate reconciliation. Reacceptance binds to a new event; old session activations will not resume. This also holds if the original TEST installation falls back to its legacy Pilot deployment profile.

## Safe acceptance checklist

On disposable data or with transport calls stubbed, verify: no publication → preview only; admin cannot approve/revoke; the same owner action on TEST/TEST1 and an additionally registered TEST; mismatched version/digest denied; independent recipient/session gate; negative outbound for worker/broadcast/automation/API; revoke blocks a previously prepared send and never replays it; a fresh acceptance requires new session activation. Check receipt/dispatch assertions using synthetic fixtures, not a real message.

## V2 candidate: one recipient list, only when Pilot is enabled

- `openwa-internal-test-v2` changes the manual TEST policy so Pilot manages its own recipient list when enabled. With Pilot disabled on the selected session, there is no extra W07 test-number grant. Manual contact permission, Inbox recipient verification and suppression, pause, limits, current owner acceptance and exact-session activation still apply. Automated workloads remain blocked.
- Candidate wording is `OPENWA_TEST_POLICY_V2` in the same bilingual source. SHA-256: `0de84431deb70eeb3fb1029d3837436605449d99dd8b9f9bf543a50e2c8bdf80`. Existing v1 text, digest and behavior are unchanged. The text above describing the unconditional manual grant applies to v1 only.
- Publish only after the V2 wording is reviewed and the application build supports it. On the dedicated TEST project, verify that the only current policy is the known v1 and perform a separately approved atomic promotion of the exact v2 while retaining the historical v1 row. Do not replace an unrelated current policy. Existing acceptance and session activation do not carry over: the owner must review V2 and then activate the chosen session again.
- No schema migration, per-database flag or automatic policy promotion. Verify on stubbed transport with Pilot off/on, no actual outbound delivery.
