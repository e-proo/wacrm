# SOF-18 / SCH-6: isolated scheduler acceptance checkpoint

**PASS only with the proposed service-only read permission fix on disposable CI.** Application: `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c`; [exact fixture](https://github.com/e-proo/wacrm/blob/f61d82468293286fdac4d498e1f81e6395834f1e/plans/sof-18/sch6-local.test.ts); [exact SQL candidate](https://github.com/e-proo/wacrm/blob/cbc1006950a10373b282af9a414cd8e254964e61/plans/sof-18/SCH6_COVERAGE_SERVER_READ_CANDIDATE.sql); [completed CI job](https://github.com/e-proo/wacrm/actions/runs/49458342611/job/152248907387), 2026-12-15 03:53 UTC. The application code was not changed. None of these changes were merged, deployed, or applied to TEST, TEST1 or Production.

| Case | Verified outcome | Reuse boundary |
|---|---|---|
| SCH-AC-01 one-time | Before a real wall-clock deadline: no firing or Task. On the deadline: one completed firing and exactly one durable Coverage V2 Task for the frozen request and revision. The schedule was terminal. | Target/run/delivery workers never launched; database/API were disposable and local. |
| SCH-AC-04 duplicate replay | A further scheduler tick preserved the exact Task association and added no Task. Replaying the matching event likewise added no Task. | Exact isolated handler and database, not shared hosted cron. |
| SCH-AC-03 business event | A synthetic shadow event linked to the exact request created one Task; wrong subject and replay left no additional Task. | No provider receipt or actual Coverage activation implied. |
| SCH-AC-02 recurrence | Simulated business clock for the first UTC tick; two durable UTC occurrences exactly 60 minutes apart. First created the Task, second was durably skipped under the reviewed overlap policy while that Task remained active. | Not a live hour-long cadence or proof that a second inactive-subject Task sends. |
| SCH-AC-06 cancellation | Cancelled rule still caused no firing/Task after its due time. Prior Task persisted. | No change to shared environments. |
| SCH-AC-11 partial lineage | Rule → recorded due instant → firing → exact Coverage V2 Task/reviewed revision. | No target/run/provider receipt in the no-send scope. |

**Zero targets, model runs, application messages and outbound messages.** No external API calls authorized; test restricted fetch to the local REST boundary, removed preinstalled `pg_net` from the empty scratch database, verified browser-role reads/writes unchanged by the SQL candidate, and the runner destroyed the stack. Only the trigger queue was manually called; no daemon, cron setup or task-delivery worker ran.

## Failure and corrective candidate

[Canonical baseline without the candidate](https://github.com/e-proo/wacrm/actions/runs/49457903481/job/152247435260) materialized the due firing, then hit HTTP 403 / SQLSTATE 42501 reading `ai_runtime_policies`; the firing recorded generic handler failure. Clean migration 246 only guarantees a subset of the server-side columns used by the actual runtime reader. Candidate uses exact service-role column SELECTs for the existing Coverage startup path with no new client access, writes or RLS changes. Do not hide the original failure or imply a guaranteed hosted deficiency: individual environments can have different grants. Carry the permissions fix forward as a separately reviewed additive change; do not copy undocumented environment privileges or widen grants to browser roles.

## Remaining

Do not replay these passed unchanged scenarios only to reconfirm them. Prior technical evidence for exact lease races, role isolation and catch-up remains valid. Next separate no-send tests: operational restart/expired-lease lineage (`SCH-AC-05`), actual scheduler denial when policy flags are off (`07`) and partial redacted monitoring (`11`). Hosted scheduling, real Pilot rollback/normal inbound, real receipt and the bounded Coverage multi-supplier run remain separate approvals. SOF-18 stays In Progress. [Linear](https://linear.app/eproo/issue/SOF-18).
