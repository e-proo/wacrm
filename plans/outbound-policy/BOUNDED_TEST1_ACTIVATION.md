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
