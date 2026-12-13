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

## Verified integrated migration bundle
Exact c10c4f993c722817914097d5ce3ce1d0771e0d6e all CI green: [CI](https://github.com/e-proo/wacrm/actions/runs/49040635763), [Migrations](https://github.com/e-proo/wacrm/actions/runs/49040635755), [integrated](https://github.com/e-proo/wacrm/actions/runs/49040635751). Job 150845931001 explicitly confirms incremental 251–259 upgrade, clean replay, catalog parity and post-reset recovery regressions. Artifact [16644971310](https://github.com/e-proo/wacrm/actions/runs/49040635751/artifacts/16644971310), size 15920 bytes, archive digest sha256:8de01f96c076e5487096acbef0b68209de30dcf512b7d4bc8e23fb9fd8dc8433, expires 2026-12-19 23:35:32 UTC. Verified via CI logs and artifact metadata; archive not independently unpacked. Disposable slots are not approved release versions. Nonfatal cleanup FK diagnostics (consent route membership, connection membership, account owner user) reflect restrictive lifecycle; no cleanup policy change authorized. No hosted mutation.

See [consolidated decision packet](DECISION_PACKET.md) for separate approval authorities and partial-release boundaries.

## Verified 5d9bb27 — canonical RPC and integrated migration evidence
All exact-head workflows passed: [CI 49041934110](https://github.com/e-proo/wacrm/actions/runs/49041934110), [Migrations 49041934115](https://github.com/e-proo/wacrm/actions/runs/49041934115), [Integrated 49041934129](https://github.com/e-proo/wacrm/actions/runs/49041934129), job 150850161414. Fixed fixture-only wrong session argument (event key supplied as session) in 5d9bb27. The actual RPC comparison passed full JSONB/byte parity and rollback catalog/ACL checks; 42 threads, 83 source messages, 82 associated, one unknown, 24 samples per variant/op.

| Operation | Baseline p50/p95 ms | Candidate p50/p95 ms | p95 change | Payload bytes |
|---|---:|---:|---:|---:|
| active_counts | 5.451/5.890 | 5.858/6.274 | +6.52% | 316 |
| active_list | 5.260/5.367 | 5.455/5.528 | +3.00% | 27123 |
| exact_filters | 3.973/4.174 | 3.404/3.853 | -7.69% | 916 |
| unknown_list | 2.661/2.697 | 1.824/1.869 | -30.70% | 882 |

Mixed results, one runner and small synthetic fixture; no claim of general speedup or API/browser SLA. Both small positive deltas under 0.4 ms absolute; not enough evidence to revert the candidate or claim no regression. [Benchmark artifact 16645392004](https://github.com/e-proo/wacrm/actions/runs/49041934129/artifacts/16645392004) SHA256 38575cc0e1b19667b01732b7100a577e083b8790ad37b338ba9d48fd8b39c313. [Integrated artifact 16646010594](https://github.com/e-proo/wacrm/actions/runs/49041934129/artifacts/16646010594) SHA256 78860647bd6279f63bccfa01e7a49ff8b5f8464f501776f68464b7121fef7bde. Logs and artifact metadata verified, not independently unpacked. Expire December 19 2026. New review-only benchmark repeats both ABBA and BAAB on 42 and 402 threads (83/803 messages), 48 warm samples per variant/operation/scale, phase p95 range diagnostic, exact JSON and payload parity, explicit fixture rollback, same immutable 218/250 functions. New CI adds downloaded migration artifact byte/source/hash/manifest/result verification and benchmark artifact round-trip. These are not hosted release IDs, promotion or approval. New exact-head CI pending.

TEST preflight remains false (last observed 2026-12-12 23:46 UTC); no policy, ledger or held Run changes. Decisions and exact deployed/local QA remain open.

## 2026-12-13 — SOF-114 integrated candidate failure and correction

Exact commit 6584242d94153670b382df0b49f5c686ed63c996: Application CI 49042699252 PASS and Migrations 49042699260 PASS; isolated integrated candidate 49042699259 FAILED at `Rehearse full integrated candidate migration upgrade`. Root cause confirmed in job 150852649587: malformed split tab-delimited `IFS` assignment at lines 150–152 of `plans/sof-114/integrated-migration-rehearsal.sh`, producing Bash `syntax error near unexpected token 'esac'`. The disposable DB reset and earlier SQL race/RLS tests had passed; the new downloaded-artifact verification branch was never reached. Fixed parsing using `tab=$(printf '\011'); IFS="$tab" read ...` and added an early `bash -n` gate for both modified shell scripts before database setup. No hosted database, migration, worker, provider, or application behavior changed. New exact-head CI pending.


## 2026-12-13 — scaled RPC evidence and targeted diagnosis
Exact HEAD 5067499d9bedcb0e211119152d645954a3f67e16 all workflows passed: CI 49043151285, Migrations 49043151271, isolated 49043151287 job 150854123141. Full candidate upgrade/replay, catalog, post-reset smokes, scaled JSON/byte parity, fixture rollback and downloaded migration/benchmark artifacts PASS. [Migration review artifact 16645789269](https://github.com/e-proo/wacrm/actions/runs/49043151287/artifacts/16645789269), SHA256 044f2b94d0bc8e81fdd1a05d6aa6902dae7c054bb27505f358dabfbeeffc3f22; [benchmark 16645854095](https://github.com/e-proo/wacrm/actions/runs/49043151287/artifacts/16645854095), SHA256 2aecb403521460cde448444f7dbad7f1335a90a68291f85e572f5f04dce96e1d; both archive round-trip verified by CI, expire 2026-12-20 UTC.

| Threads | Operation | Baseline p50/p95 ms | Candidate p50/p95 ms |
|---:|---|---:|---:|
| 42 | active_counts | 5.943/6.924 | 5.597/6.113 |
| 42 | active_list | 5.329/5.400 | 5.103/5.510 |
| 42 | exact_filters | 4.268/4.331 | 3.270/3.541 |
| 42 | unknown_list | 2.717/2.798 | 1.866/1.972 |
| 402 | active_counts | 2719.662/2791.250 | 2689.728/2765.739 |
| 402 | active_list | 2594.079/2670.049 | 2514.107/2568.393 |
| 402 | exact_filters | 2492.079/2554.066 | 2471.808/2521.354 |
| 402 | unknown_list | 76.935/79.054 | 69.234/71.542 |

48 samples per variant/operation/scale; 768 total. No representative browser/API SLA. 402-thread candidate phase p95 varies substantially (exact_filters 7.238–2523.525 ms), both variants have a >2s cliff; do not declare performance accepted. The preceding fixture was loaded inside a rollback transaction without explicit ANALYZE, and plans were not captured. Statistics/plan-cache/JIT/rescans are hypotheses, not proven causes. New bounded diagnostic executes actual service-role RPC on 402-thread fixture with fresh auto/custom/generic, generic without JIT, refreshed stats auto/generic, and isolated materialized-row-source experiment (before/after statistics); per-call results and reltuples/relpages, full JSON/byte parity. Optional session-local auto_explain nested plans with buffer metrics in dedicated samples, capability noted; instrumented timings not used for benchmark. Experiment replaces only wrapper 250 within rollback, no release SQL or production settings. Separate regular 768-sample benchmark now explicitly analyzes relevant fixture tables first; previous un-analyzed evidence retained, not conflated with new results. No hosted DDL/DML, active migration, app code or ACL changes. New CI pending; acceptance remains blocked until cliff explained, representative benchmarks and approved TEST acceptance.

## Latest acceptance evidence (05947f3)
All three CI workflows and both artifact round-trip verifications passed. [Inbox performance acceptance](../sof-109/INBOX_PERFORMANCE_ACCEPTANCE.md) records independent archive verification, same-session statistics diagnosis and refreshed benchmark. Keep 250 unchanged. Synthetic SQL evidence is not representative browser/API/worker acceptance. TEST read-only at 00:28 UTC still gate false: paused worker, outbound enabled, one held legacy inbound, ledger246, no A RPC. No approval inferred. New CI-only cleanup preserves synthetic evidence and restores previous global policy until reset, verifies exact fixture absence; does not resolve SOF-113 retention policy.


## 2026-12-13 — TEST maintenance prefix applied
Owner confirmed WACRM stopped. Existing contiguous 247–250 function-only migrations applied on pinned TEST pqirsnfupofhulmewakq and individually verified; exact hosted ledger 20261213010732, 20261213010821, 20261213010831, 20261213010841 (count 180). Six source bodies and service-only ACLs match Git. Eight read-only Inbox smoke cases plus service-role valid actor and denied unknown actor/account checks passed. Full conservative gate remains false, held Run unchanged, no worker/transport invocation or data/retention/activation changes. A/B/D/C and D1–D5 candidates not applied; no application deploy/merge. Scoped pre-change function snapshot is not a full DB backup. See `plans/ops-simple-integration/TEST_247_250_APPLIED.md` for evidence and limits.


## 2026-12-13 — Recovery prefix applied on TEST
Exact tracked 33bc981 all CI green (49051072547/49051072563/49051072507). Applied 251–255 on pinned TEST with exact Git bodies; ledger 180→185, tail 20261213013454; 13/13 function body/service ACL comparisons and 13/13 rollback-only absent-identity negative checks passed. Held Run/disabled worker and outbound unchanged, no data/retention/activation change. Additional A/B/D rollback-only ACL/negative feasibility PASS on actual 255, verified complete rollback; A/C still absent, legacy ACL unchanged. See `plans/ops-simple-integration/TEST_251_255_APPLIED.md` for exact hosted version mapping, function hashes, verification and blockers. No full app deployment or permanent A/B/D/C promotion, independent decisions and full gate still pending. Do not restart old runtime. Scoped catalog recovery material not a full backup. No new application behavior or historical migration changes.
