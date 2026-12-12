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

