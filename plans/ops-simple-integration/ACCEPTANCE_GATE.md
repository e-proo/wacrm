# OPS-SIMPLE integrated acceptance — execution gate
**Review only. DO NOT MERGE OR DEPLOY.** Pinned TEST `pqirsnfupofhulmewakq`. Base `refactor/service-platform-v2` at `bba52fe4281d106f73de6069b3dd4100e8f6b0d2`. Prior exact integrated HEAD `dd5a9e8d8f18337eec71943d79e14eab6707252b`: CI 49039927892, Migrations 49039928715, isolated candidate 49039927895 all SUCCESS. New commit requires its own results.

| Gate | Existing evidence | Remaining acceptance / owner |
|---|---|---|
| SOF-102 | ADR and read-only TEST inventory, two measured DB microbenchmarks | Representative same-dataset baseline, local/deployed HEAD and external caller census, W07 policy decision |
| SOF-103 / 111 / 112 | Pinned W07 consent/dispatch/finalizer SQL and race tests | Product/owner bounded TEST no-send acceptance; no scope expansion |
| SOF-104 / 114 A/B/D | STOP/claim fence, runtime settings, role denial and races, Task/Run/Target control candidates | Explicit contract promotion, deployed writer inventory and coordinated maintenance |
| SOF-113 / 114 C | Lifecycle ADR and monotonic suppression isolated SQL | Product/Legal/Security retention and actor/deletion approval; no hosted application |
| SOF-105–108 | Integrated code and previous CI; historical owner UI report is not current exact-head visual acceptance | Exact build desktop/mobile RTL/LTR light/dark and workflow review |
| SOF-109 | Measured read-path changes, recovery, generation fencing and read-only evidence | Current exact CI, complete paired migration rehearsal, external in-flight effect/usage-accounting gaps, representative measurements, operator reconciliation |
| SOF-110 | Prior CI and older owner visual report | Remains blocked by 103–109; approved TEST no-send migration/acceptance, rollback, separate live authorization and release decision |

## Shortest safe path
1. Verify full integrated candidate CI and artifact (manifest and SHA256, exact source commit, complete ledger, incremental and clean replay). Review-only slots 251–259 are not release IDs. Existing active migrations 247–250 are not applied to hosted TEST. Do not promote C without retention decision; separate approvals per slice.
2. Obtain explicit owner decisions: W07 consent scope; SOF-113 retention/deletion; compatibility of direct REST writers and runtime strict patch; maintenance/quiescence and no-send migration authorization. No policy activation. Confirm external logs and exact deployed app/worker revision. See [rollout review](../sof-114/TEST_ROLLOUT_REVIEW.md) and [reconciliation protocol](../sof-109/RECOVERY_RECONCILIATION_REVIEW.md).
3. Observe current TEST gate with the two read-only SQL scripts. Prior snapshot one held legacy inbound Run and outbound enabled despite paused Task worker. No active leases is not process quiescence. No local effect evidence is not replay authority. Do not mark resolved or delete evidence by SQL patch.
4. Promote only approved files in ledger order, pair app changes with RPC and ACL changes, verify catalog/grants/RLS and no-send acceptance. Do not deploy current app without required review RPCs. Keep old browser-write clients offline; no automatic grant rollback. Production and real sends separately authorized.
5. Capture exact-HEAD performance and visual acceptance on comparable test data, using baseline protocol in [ADR](../OPS_SIMPLE_00_ADR_BASELINE.md). Record per-flow desktop/mobile p75 LCP/INP/CLS, API p50/p95, payload/query counts, worker queue lag/concurrency/recovery and resources; record run conditions, before/after and failures. Reuse historical evidence only where contract unchanged and exact provenance recorded. No claim of representative performance from sparse TEST data.
6. Review SOF-110 criteria and remaining independent release gates; change Linear statuses only with actual acceptance evidence. Implementation, CI, hosted TEST, live acceptance and Production are separate gates.

## Operational decisions still needed
No approval inferred from "tests ready" or "continue". Candidate migration package is not a release. External in-flight effects, atomic target+Run settlement, supplier/human pause paths and release-to-final-usage budget gap remain known reliability limitations. Decide severity and acceptance before release; do not invent another worker or replay system. 
