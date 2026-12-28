# TEST1 integration review: provider-bound checks (not a release)

The test target is the application checked out from `refactor/service-platform-v2`
and connected to `test1` after the acceptance prerequisites below are met.
This pull request does not modify the hosted database, W07 policy registry,
account flags, queue, production, or existing provider delivery by default.

## Review control

`WACRM_OUTBOUND_POLICY_REVIEW=true` is **not** a send enablement switch. It
applies additional fail-closed checks on registered TEST projects only.
Leave it unset for the existing hosted TEST1 setup: the installed W07 policy
is V2 (manual only), and the verified SOF-115 suppression predicate and the
new exact task approval/finalizer RPCs are not present there. Setting the
variable before those foundations are installed may block currently working
manual sends. Do not start or run a general worker based on this PR.

## Actual dispatch paths

| Path | Review-mode checkpoint | Positive authority / current limitation |
| --- | --- | --- |
| Signed-in direct send and scoped Inbox | Existing server identity, exact account/conversation/contact/provider/recipient, original durable work creation, current permissions and suppression immediately before I/O | Stable attempt key; exact approved Meta template or verified current Meta conversation window where required. Scoped Inbox retains its dispatch marker. OpenWA never accepts a Meta template. |
| Agent task and scheduled task firing | Outbound delivery before provider dispatch; existing receipts and ambiguous outcomes preserved | Existing REVIEW is not an exact send permit. Until the current task/schedule revision, recipient and approved content can be verified together in the atomic finalizer, refuse. |
| Broadcast/campaign | Common broadcast delivery, before resolving transport or reserving recipient status | Refuse until the approved immutable campaign revision is bound to each eligible recipient and its reserved attempt. |
| Automation rule and legacy Flow | Automation checks outbound step types on initial execution and wait-resume. The common conversation-send core also refuses unbound sends before route resolution or reservation, covering legacy Flow prompts and reprompts. | Active rule, active Flow and event logs do not prove approved immutable revision, audience or content. Refuse before provider invocation. |
| Public API | Authenticated account/API scope before CRM writes or resolving delivery | A scoped key and valid attempt ID do not prove owner-approved purpose/recipient grant. Refuse. |
| Shared OpenWA and Meta adapters | Defense-in-depth at the actual provider boundary | Generic callbacks are not permits. Review allows only a server-bound manual verifier for the same connection, recipient, payload and stable attempt; unchanged W07/Meta rules continue to apply. |

System authentication/approval PIN notifications are not new outreach
authorizations. This review does not promote, migrate or change those
separate security flows.

## Remaining before the all-path live test

1. Bring the exact suppression/owner-review SQL and pinned task finalizer up in
   a disposable database with rollback/race tests first. Confirm the migration
   can be rolled back without resuming any prior work.
2. Add or reuse persistent authorities per automated path: account/actor,
   active policy/digest, exact connection, work revision/content, recipient
   permission, suppression state, and one-shot reservation, checked together.
   Wire the remaining approved path to the provider only after that proof.
3. Test both allowed and refused runs at each actual endpoint/worker with
   synthetic recipients/providers, including duplicates, revocation during
   a reservation, provider timeout, and a previously held job unchanged.
4. Only then trial the approved release on `test1` with explicitly test-owned
   recipients. This document and the denial checks are not evidence of a live
   delivery, permission to publish the policy, or authorization to replay work.

## Acceptance gates for the automated routes

A green regression run is not positive acceptance for a path that always
denies. Keep the route closed until its existing send code proves the permit
without a test-only bypass. Mocks replace only the provider and fixture
storage; they must not replace the provider-bound decision being tested.

- **Agent tasks (immediate/scheduled):** bind the owner's approval to the
  current policy, exact content and target, and task or schedule revision. For a
  schedule, also verify the durable occurrence and cutoff. The existing
  bounded task finalizer is evidence for its specific SQL path only.
- **Broadcast/campaign:** bind the owner's approval to immutable campaign
  content, channel and audience. Verify current purpose consent and
  suppression per recipient and consume only that recipient's attempt.
- **Automation:** bind the owner-approved rule revision, audience, purpose and
  exact outbound step to the occurrence. Recheck after a wait; a resumed step
  is not a new grant.
- **API:** require a server-resolved owner grant covering the API key and
  purpose, exact current target and channel. A scoped key, a caller's claim of
  approval, and an idempotency key together are not recipient permission.

Manual-review bindings include the resolved provider as well as connection,
recipient, attempt and content. Synthetic transport tests cover refusing a
binding from another provider and refusing to reuse the same in-memory
binding after a provider timeout. These are boundary checks, not proof that a
separately constructed request cannot replay a durable attempt.

## Shared application fence and current readiness

Automated review requests use the same last-provider checkpoint on Meta and
OpenWA, but a different durable atomic begin operation for each authority:
agent task, schedule occurrence, automation occurrence, campaign recipient, or
API key attempt. Campaign and broadcast share a storage operation and retain
their distinct path values. The in-process callback is not the authorization:
an absent database operation, non-boolean result, revoked grant or reused
attempt stops before the provider. Existing OpenWA session/Pilot/cap checks
still run; this does not change or satisfy the current manual-only W07 terms.

The contract binds the account, connection, provider, recipient, stable
attempt and immutable provider request. The content digest is lowercase
hex SHA-256 of UTF-8 canonical JSON
`["wacrm-reviewed-outbound-content-v1", reply-or-null, content]`: sort
object keys lexically, retain array order and string content exactly, omit
undefined object members. Empty/missing fields are not interchangeable.
Current automated binder accepts plain text and Meta templates only. No
shared API credential, journal row, callback or owner UI action alone
supplies recipient consent. Do not implement a durable RPC that always
returns true or that trusts input claims.

- The reviewed API POST can only resolve pre-existing destinations, using a
  DB grant lookup scoped to the authenticated API key and exact text/attempt.
  It does not upsert contacts in review. The actual grant lookup and
  transactional begin RPCs are not installed.
- Campaign delivery can pass through the shared fence for one explicitly
  scoped pending recipient. The guarded reservation RPC must itself perform
  the pending→sending compare-and-set; the existing queued worker stays
  blocked in review mode. No UI or worker supplies a grant yet. Campaign
  permission needs independent recipient evidence, not task consent.
- The Task delivery entry point can use reviewed text for an exact
  reservation. It has separate immediate/scheduled scope, no queue-wide
  claim, and no fallback. The scheduled predicate checks the recorded firing,
  approved revision and current pause/edits; one-off and recurring occurrences
  are never inferred from a caller timestamp. No worker/UI supplies these
  reviewed grants yet, and the previous Normal TEST grant stays manual-only.
- Reviewed automation text binds the exact original log and rule/step. Its
  fixture creates an explicitly synthetic occurrence. Real approval still
  needs to park and resume the same original occurrence, not a fresh trigger
  replay. Legacy Flow prompts need their own audited workflow before use.
- The API, campaign and automation SQL are isolated review candidates, not
  hosted migrations. The API smoke test verifies exact one-shot consumption
  in PostgreSQL. A live publisher, consent writer or owner permission is not
  created by a test fixture.
- Synthetic provider tests replace W07 and RPC data at explicit boundaries.
  They verify exact payload, no handler bypass, wrong scope, revoke before
  dispatch and one in-process callback attempt. A real PostgreSQL acceptance
  test must still prove durability across two processes and retry attempts.
