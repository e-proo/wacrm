# SOF-18 — SCH-AC-05 and SCH-AC-07 isolated checks

**PASS in disposable CI**: [exact job](https://github.com/e-proo/wacrm/actions/runs/49458828620/job/152250524237) at 03:57 UTC, 2026-12-15, application commit `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c`, [exact fixture](https://github.com/e-proo/wacrm/blob/b04006e617b81028e230da77ad3930135a64dc2b/plans/sof-18/sch6-recovery-local.test.ts). Reused the reviewed-on-QA server read candidate from [the earlier checkpoint](https://github.com/e-proo/wacrm/blob/91b2763175dfbf9436182330d362668fc176ffbb/plans/sof-18/SCH6_LOCAL_ACCEPTANCE_RESULT.md). No earlier acceptance case was rerun by this workflow.

1. The actual Coverage V2 handler created one Task under the first firing lease. The fixture simulated process exit before completion by expiring only that synthetic lease. A new actual queue tick reused the same firing/Task IDs and completed it. The old lease owner could not finalize it. Count stayed one Task.
2. Account worker flag off: a different due rule produced no firing. With only claim/materialization enabled and outbound runtime disabled, the handler recorded the expected `COVERAGE_SOURCING_RUNTIME_NOT_READY` and created no Task. This proves actual scheduler integration for the runtime flags, not the separate per-identity opt-out, budget or hours gates.
3. Zero targets, model runs, outbound rows and application messages throughout. Teardown succeeded. Not a hosted restart, actual provider receipt, live transport outcome, or approval to apply the candidate.

The fully controlled provider/identity denial matrix, hosted rollback, bounded human takeover/decline acceptance and provider-receipt lineage stay separate. Do not re-run this unchanged receipt-free case as a proxy for them.
