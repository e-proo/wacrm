# SOF-18 — real no-send catch-up on a synthetic backlog (SCH-AC-09)

**PASS in disposable CI**: application `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c`, [pinned fixture](https://github.com/e-proo/wacrm/blob/cfa2559b5d1763c4f3b3bc4f84dc14fef8f28e0a/plans/sof-18/sch6-catchup-local.test.ts), [completed CI](https://github.com/e-proo/wacrm/actions/runs/49497220530/job/152378195763), 2026-12-15 08:27 UTC.

A synthetic hourly rule was backdated to create three missed intervals while the actual application and database clocks remained real. The real scheduler trigger-queue call materialized only the latest due occurrence, completed exactly one Coverage V2 Task, recorded three skipped intervals and retained the next UTC occurrence. Immediate re-execution created no duplicate. Zero delivery targets, model runs, messages and outbound rows. No daemon, cron, dispatch worker, provider, hosted environment or deployment; local teardown succeeded.

This tests actual application catch-up/Task creation, distinct from the existing SQL-only materialization smoke. It used the independently audited narrow 47-column scheduler service-read candidate, confirming that candidate works on this real scheduler scenario. It does not re-certify every prior scenario with different permissions, test real hosted downtime, or authorize applying the candidate.
