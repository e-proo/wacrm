# SOF-23 / SOF-24 / SOF-66: Coverage V2 acceptance handoff (no send)

**Application baseline:** `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c`. This is a test plan, not a PASS or rollout permission. [SOF-23](https://linear.app/eproo/issue/SOF-23) / [SOF-24](https://linear.app/eproo/issue/SOF-24) / [SOF-66](https://linear.app/eproo/issue/SOF-66) remain open.

## Reuse before re-testing

- [Merged migration workflow](https://github.com/e-proo/wacrm/actions/runs/49454291035/job/152235257961): named checks for exact SOF-66 multi-recipient pending edit, service-only grants, connection-bound consent, crash recovery, guarded TEST cutover, and Coverage sourcing outcome. These are technical baselines at the merged version, not bounded transport acceptance.
- [Merged application workflow](https://github.com/e-proo/wacrm/actions/runs/49454291107/job/152235258508) and [TEST1 UI](https://github.com/e-proo/wacrm/actions/runs/49454630150/job/152236411906): use as regression evidence at that commit; do not count opening the task list as a multi-recipient creation/edit journey.
- [SOF-18 prior TEST1 control check](https://github.com/e-proo/wacrm/blob/48d5b252ef5a54c81239c57ac998cb6b60a78f14/plans/sof-18/SCH6_TEST1_NO_SEND_CHECKPOINT.md): reviewed paused controls, not a scheduler tick or delivery. Link the scheduler run separately.

## New no-send batch

Use one disposable database and one Coverage V2 request with one owner, one ordinary actor, one revision, one dummy verified connection, and three synthetic CRM contacts. Contact B has no matching supplier history; contact C is ineligible/opted out in a dedicated variant. Use local-only application RPCs and a synthetic provider adapter/receipt if exercising transport. Do not count a test's generated/simulated receipt as a provider receipt. Keep no network-capable outbound job, hosted workers, provider credentials or provider connections.

| Case | Stimulus | Required evidence |
|---|---|---|
| CV-01 exact cohort | Submit A and B in that explicit order. Attempt duplicate, requester, missing and foreign-account selections. | One Task, exact ordered IDs, rejects leave no extra Task. Missing supplier history is advisory, not consent. Role and routing gates unchanged. |
| CV-02 route change / approval | Change route in a pending task then use the old route; repeat when a target has already been reserved. | Pending edit follows current review; old scope cannot send; edits after reservation denied. Keep route and approval evidence distinct. |
| CV-03 replies / decline | Simulate A declining and B replying with a partial offer, replay both; replay a reply under the wrong target. | Correct target/message correlation, no cross-target write, no duplicate outcome; report partial/unfilled capacity truthfully. |
| CV-04 ambiguity / human takeover | Simulate ambiguous receipt then interrupt/replay. Take over as human and deliver an ordinary synthetic inbound message. | No blind resend on an ambiguous outcome; no automated activity after takeover, ordinary inbound preserved. |
| CV-05 cancellation and rollback | Pause, settle or surface outstanding reservations; revert disposable policy to disabled. | No new outbound/runs after disable, terminal evidence retained; ordinary inbound unaffected. |
| CV-06 redacted evidence | Capture app SHA + fixture SHA, job link, per-case test IDs and counts; no customer data, no provider keys. | No leaked token, phone, or payload in logs. Separate actual, simulated and deferred outcomes. |

**Order:** no-send automation/fixtures above after or alongside isolated scheduling acceptance, then an explicitly authorized hosted bounded acceptance with 2–3 consented internal contacts. Before any hosted acceptance: verify exact environment, account, route, credentials, reviewed revision/policy and rollback, then obtain separate approval. No promotion to Production; no bypass of customer opt-out, hours/budgets or consent controls. Builder internal release remains gated by SOF-18/23/24/66 and standalone protection checks.
