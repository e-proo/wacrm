# SOF-115 review batch | DO NOT MERGE OR DEPLOY

Implements a review-only contract against the f87b8c5 integration snapshot. The approved behavior is permission for genuinely new outreach only. The action itself must not call a provider, expand a consent gate, or wake old queue items. The customer-facing operation is disabled by default; the release API rejects all hosted Supabase URLs, even when a flag is present. The ingress capture flag is also off by default. No candidate is in the active migrations directory.

| Linear | Included | Gate still open |
|---|---|---|
| SOF-117 | Strict original occurrence extraction, signed Meta/OpenWA membership evidence, append-only capture, rollback fixture | Run the full PostgreSQL CI fixture on the exact review SHA; accept production ingress coverage only through a separate review. |
| SOF-116 | SQL/API eligibility and idempotent release, stale version check, preservation of separately recorded admin restrictions, recording cutoff, no legacy backfill | Legacy mixed/unproven restrictions stay fail-closed; PostgreSQL concurrency and immutable sender-generation coverage before rollout. |
| SOF-120 | Contact card, authorized role, RTL/translations, stale and uncertain UI handling; public flag off by default | Real signed-in browser acceptance; do not expose hosted action. |
| SOF-119 | Sender census, fail-closed RPC boundary and mocked final Meta/OpenWA adapter tests | Review wiring for the retained Task text/scheduler lane exists; production release exceptions are not authorized by this veto and full CI/TEST acceptance stays open. Production sender/queue wiring requires immutable stored origination/generation and non-retryable suppression settlement. No sender uses this helper in production today. |
| SOF-118 | Exact-head application/baseline workflows and disposable SQL CI with real Meta and OpenWA fixtures plus customer-release fixture | CI results, concurrency ordering, workload/provider coverage, and authorized no-send TEST acceptance (SOF-110) remain gates. |

## Current scope after owner revision
New release enforcement is scoped to Agent Task text and established scheduler occurrences only. Direct sending (including direct REST/API), templates, broadcast and automation/flows are deferred to the integrated policy after Tasks/Approvals acceptance; existing guards remain unchanged. The candidate release now records only Task scope in its journal and leaves the shared suppression row untouched. Task-only SQL provenance is consulted inside the review reserve/claim wrappers and at the provider boundary. The wrappers add a veto without overriding shared suppression or any existing authority. They are default-off and do not authorize hosted use. No scope-excluded workload is changed.

## Non-negotiable next integration

Do not widen the route's local-only check or enable hosted flags to demonstrate the UI. Wire the generation at creation of the original work, not delivery time, requeue or resume. A release audit cutoff is a review primitive, not proof of which committed generation a producer observed; each sender must carry that immutable generation through final reservation. Keep suppression denials separate from retryable or ambiguous provider outcomes. D01–D03 require old unattempted, old known-unsent, unknown-result, and genuinely new occurrence coverage across the documented sender census. Flipping a flag, clearing the old projection or routing through a different session is not an acceptable shortcut.
