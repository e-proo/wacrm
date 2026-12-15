# WACRM — overnight no-send acceptance, 15 December 2026

**Decision:** ready to review the least-privilege changes as separate proposals; **not** ready to enable the hosted scheduler or send. Application `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c`; the fixtures and records are on a separate QA branch. No merge, deploy, hosted change, scheduled worker activation or real message.

| Verified in disposable CI | Evidence | Scope limit |
|---|---|---|
| One real-time scheduled occurrence creates one Task, replay no duplicate; cancellation, matching synthetic event, simulated UTC recurrence | [scheduler CI](https://github.com/e-proo/wacrm/actions/runs/49458342611/job/152248907387) | Recurrence used simulated clock; no worker daemon or transport. |
| Expired lease recovers same Task; disabled account/runtime flags block scheduling or Task creation | [recovery CI](https://github.com/e-proo/wacrm/actions/runs/49458828620/job/152250524237) | Not a hosted process restart or per-recipient delivery policy test. |
| Tenant-scoped scheduler health, stale alert, no ID/error leakage and read-only state | [health CI](https://github.com/e-proo/wacrm/actions/runs/49487917499/job/152347103380) | Local auth environment seams injected; no live heartbeat/receipts. |
| One Coverage Task for ordered pair, replay, tenant and route rejection | [selection CI](https://github.com/e-proo/wacrm/actions/runs/49459534178/job/152252867942) | Not the full browser journey or the actual dispatch cohort. |
| Synthetic replies isolated; decline; human signal preserves message without new run | [reply CI](https://github.com/e-proo/wacrm/actions/runs/49463061466/job/152265605651) | No human takeover from the dashboard or actual provider traffic. |
| Ambiguous reply not auto-routed across two tasks; exact reply chooses correct one | [ambiguity CI](https://github.com/e-proo/wacrm/actions/runs/49470905497/job/152290721927) | This is ambiguous inbound correlation, not an unknown outbound send receipt. |
| Actual response handler persisted an incomplete partial quote; replay no duplicate or approval, order, reservation or send | [quote CI](https://github.com/e-proo/wacrm/actions/runs/49479511920/job/152319271147) | No complete offer approval/execution. |
| Clean-baseline 403 narrowed to exact 47 server-read columns (no write, ACL grants with grant option, browser privilege or RLS change) | [ACL CI](https://github.com/e-proo/wacrm/actions/runs/49463956205/job/152267660952) and [narrow SQL](https://github.com/e-proo/wacrm/blob/6e3801ec00978e8374954ec685338c4291569a14/plans/sof-18/SCH6_COVERAGE_SERVER_READ_REVIEW.sql) | Standalone proposal; reply-only `coverage_regions.status` is an additional separate read requirement proved in the quote run. Neither applied to hosted. |

## Recommended next decision

1. Review the 47-column scheduler proposal as an additive change and the reply-only `coverage_regions.status` grant separately. Confirm actual target-environment baseline and recovery/rollback readiness before any environment application.
2. Keep the scheduler and Pilot disabled until there is separate authorization and a controlled hosted acceptance plan. Before promotion, independently verify per-recipient consent/limits, complete quote approval, authorized human takeover, reconciliation of ambiguous outbound receipts without blind resend, and idle rollback with usual inbox unaffected.
3. Preserve the above as verified claims for this exact code + data scope; do not replay passed cases just to reconfirm them. [SOF-18](https://linear.app/eproo/issue/SOF-18), [SOF-24](https://linear.app/eproo/issue/SOF-24), [SOF-66](https://linear.app/eproo/issue/SOF-66) remain open.
