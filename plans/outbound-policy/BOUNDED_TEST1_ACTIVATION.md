# Bounded TEST1 outbound acceptance

Target: development branch and wacrm-test1 only. Keep the existing review
selector off until the positive and negative acceptance criteria pass. Merging
review code is not permission to send.

## Manual, and one Agent Task first

- Direct/Inbox manual sending already has its deployed W07 path. Recheck it
  with a fake provider as a control; do not broaden W07 simply to test workers.
- The queued owner-review receipt is an audit approval for task settings,
  not permission to dispatch a rendered message. Produce preview content
  without a worker claim/provider call. Bind the approved task revision,
  exact rendered text, tenant, connection, verified recipient and current
  policy/consent evidence. Do not infer approval for model-produced text from
  the existing settings receipt. Do not require Pilot to be enabled.
- Reuse the existing attempt reservation and SOF-115 suppression boundary
  rather than a second sending path. One bounded dispatch checks that approval
  and recipient evidence are still current and that the work predates no
  applicable cutoff. The final decision atomically allows at most one
  fenced reservation; no claim of the general queue. Preserve uncertain
  provider outcomes for reconciliation instead of retrying.
- First acceptance: synthetic task, TEST-owned/mock provider, one contact,
  Pilot off, exactly one provider invocation after complete approval.
  Repeat on the same attempt, stale text, revoked recipient permission,
  changed reviewed task, old suppressed work and cross-tenant target: zero
  provider calls. Scheduled follow-up adds exact occurrence/revision and
  verifies that edits/cancellations invalidate the permit.

## Remaining route-specific bindings

| Path | First accepted unit | Required boundary |
| --- | --- | --- |
| Broadcast / campaign | One new job and one consenting recipient | Exact job-only claim, approved immutable campaign/rendered content, consent for the campaign purpose (not Agent Task consent), recipient snapshot, suppression check and one fenced attempt. Never globally lease the old queue to test. |
| Automation | One durable event occurrence and one approved text step | Verified source event identity, approved rule/step revision, rendered content and recipient pinned, current authorization after any wait. A new run log alone is not replay protection. |
| External API | One current scoped credential and one exact test intent | Resolve key identity on the server; use exact existing TEST conversation/recipient without CRM creation on denial, pin payload/purpose/provider/connection and attempt key, recheck revocation and suppression at dispatch. |

For each route, require a positive run through the real application boundary
with only the transport replaced, then verify one winner under concurrent
claim, no repeat on ambiguous outcomes, no preexisting work touched, and
zero calls under stale/revoked/foreign proof. Record each route independently.

### Exact-text confirmation candidate (not a send permit)

The preview endpoint accepts an explicit confirmation of its current fingerprint.
It rederives the same scope, then writes a hash-only, non-renewing 15-minute
receipt via the isolated SQL candidate. The receipt never sends, changes a task's
state, or becomes eligible for the global queue. The same request returns the
original receipt, and a changed payload, revoked consent or changed W07 policy
is rejected. No schema is added to the automatic migration path by this slice.

The smoke file beside the SQL exercises the real queued-review and confirmation
functions in disposable PostgreSQL, with fixture recipient-consent state.
This is not a substitute for full database and stub-provider acceptance.
The dispatch slice still must carry the frozen revision across the queued-to-run
transition; compare the exact adapter payload and current authoritative evidence
before atomically consuming any approval alongside the existing reservation.

The isolated final-dispatch SQL candidate composes the existing Normal TEST
SOF-115 finalizer with an additional veto in the same transaction. It compares
the receipt to both reservation bytes and the wire payload digest, and records
at most one attempt per task. A veto rolls back the provisional dispatch marker.
It does not call or register a provider and is deliberately not referenced by a
worker or the live adapter. The disposable PostgreSQL smoke uses a **fixture**
SOF-115 finalizer and records one simulated provider handoff. Before acceptance,
exercise the candidate on the full existing SOF-115 database fixture and wire its
digest to the actual adapter input, after a targeted new-task claim (not the
global worker). The real task remains unclaimed.

The exact GitHub database check now exercises the real SOF-115/W07 finalizer.
On the application side OpenWA freezes its text payload before the final
checks, and the bounded fence hashes that same payload. The adapter test uses
a fake RPC and a fake provider; the code does not register a new sender or
change all-path review admission. A targeted fresh-task lifecycle, with an
explicit single-task claim and no global worker activation, remains required.
