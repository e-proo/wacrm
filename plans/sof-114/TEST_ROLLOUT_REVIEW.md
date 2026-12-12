# SOF-114A / SOF-109 — controlled TEST rollout review
Status: REVIEW ONLY / BLOCKED. Not a deployment authorization.
 
## Evidence
- Exact integrated head `05b3e6e1196c7a3955c387ebf5c8541b796c298b`, base `bba52fe4281d106f73de6069b3dd4100e8f6b0d2`, PR #14 Draft. All three CI successful: [application](https://github.com/e-proo/wacrm/actions/runs/49032570608), [migrations](https://github.com/e-proo/wacrm/actions/runs/49032570595), [candidate](https://github.com/e-proo/wacrm/actions/runs/49032570596).
- Job 150819796185 confirms 30 parser tests, incremental 251 upgrade and clean replay, first-row and both STOP lock orderings, membership revocation, Task/Run/Target ACL replacement, suppression/dispatch/idempotency, W07/claim/finalizer and lifecycle regression. [Review artifact](https://github.com/e-proo/wacrm/actions/runs/49032570596/artifacts/16642230097) (archive digest sha256:e27ca6b5a88b2eadecb31bcbe4cfb54ce3449b107928c85cc18afddd743b58b4). Metadata and logs verified; archive bytes/manifest not independently unpacked. Preserve and reverify artifact before approval. Candidate SQL blob edd31c4a767492b971b92ab4b685de2a3a76c41a.
- Hosted TEST project pqirsnfupofhulmewakq, observed 2026-12-12T22:16:45Z, ledger tail 246 = 20261209010541 (sof103_normal_test_execution), 245 = 20261209003048 (sof103_recipient_consent_evidence). Hosted versions are timestamps and names may differ from repository sequence IDs. Never blindly run db push, repair or reset against hosted TEST. No migration applied.
- Execute [read-only observation](runtime-rollout-preflight.sql) through the explicitly selected TEST connection before and after approved work. Exact query executed successfully on TEST: 1 account/policy, 0 missing, 0 worker-not-paused, 1 outbound-not-disabled, 0 active leases, 1 unsettled Run, 0 unsettled Task/outbound/firing. Browser INSERT/UPDATE/DELETE remains; A RPC absent. The conservative quiescence snapshot is FALSE. This is a database snapshot of these Agent surfaces only, not process shutdown evidence, global WhatsApp safety or approval.
- Claimed Run is non-task-backed inbound/customer, attempt 1, lease expired ~532 hours, no outbound message link or completion timestamp. Do not infer no external effect from missing link. Existing sweepAgentRuns in src/lib/ai/runtime/recovery.ts would requeue attempt <10, so do not run recovery as a rollout shortcut. Inspect run evidence, provider/worker status and authorized reconciliation separately. No requeue/cancel/finalize performed.
 
## Compatibility / ownership review
- Base runtime-policy PUT reads/merges/upserts as authenticated; candidate PUT calls service-only update_account_runtime_settings_v1 with trusted context and preserves GET. RPC rechecks locked membership and explicit patch allowlist. Existing row worker/outbound flags preserved. Missing-row runtime loader already reports outbound false; DB task_worker_enabled default is true. Proposed new-row explicit false for both plus initial audit is an intentional contract change requiring review. All current TEST accounts have a row; does not prove future accounts or external clients.
- Hosted catalog: 11 routines literally reference ai_runtime_policies; none executable by anon/authenticated. Two literal writers: service-only set_agent_task_worker_enabled and set_ai_agent_task_test_cutover_mode; existing STOP and account cutover are separate. Literal census is not proof of no indirect/dynamic/external write path. Confirm all actual deployed clients, service scripts, and UI PUT payloads; strict unknown field rejection requires acceptance. Never grant authenticated mutation as fallback.
- B/D legacy Task/Run/Target DML removal and C suppression receipt lifecycle remain separate approval gates. Do not infer readiness of full integrated PR from A alone.
 
## Pinned proposed sequence (not approved)
| Order | Repo migration / candidate | Git blob |
|---|---|---|
| 247 | 247_sof103_w07_dispatch_and_preclaim_finalizer.sql | a79ce85d30482e11ce0e04496f1477e4722b3719 |
| 248 | 248_sof104_atomic_worker_pause_claim_fence.sql | 48e047380acf00b76eede0e19734543a60aadc86 |
| 249 | 249_sof109_openwa_intake_recovery_prefilter.sql | 1cafe90f613df6aba19503f05103e95b641fefd4 |
| 250 | 250_sof109_inbox_filtered_directory_reuse.sql | 86d8d343e8538b94661ad16f69dc8f68c65c0258 |
| proposed 251 | runtime-settings-candidate.sql (CLI rehearsal artifact only) | edd31c4a767492b971b92ab4b685de2a3a76c41a |
 
## Required operator sequence
1. Obtain explicit authorization for TEST-only changes, no real sends, and scope of approved policy changes; resolve W07/SOF-113 and B/D/C separately. Identify exact deployed app/worker HEADs and external writers, review initial row and strict request contract. Do not deploy full integrated PR with missing RPCs.
2. Record full ledger and exact function definitions/ACL snapshots; compare historical timestamp name mapping and pinned blobs against live schema. Review backup/restore and forward remediation. Quiesce settings/Task/Agent routes and all relevant workers/schedulers/provider send paths using approved controls; verify no new claims, active requests or in-flight sends. Do not use this snapshot alone to establish process state.
3. Resolve stale claim through evidence-based authorized reconciliation (never blind replay). Review outbound-enabled flag and authorized no-send control. Rerun observation and require a clean snapshot plus operator proof of quiescence. No worker resume or account activation.
4. Apply each approved additive migration in order using individually reviewed ledger entries on the exact TEST project; verify catalog and ledger after each, stop on drift. Never invent hosted versions or overwrite previous migrations. A promotion requires exact artifact/hash review and approved active migration, not merely copying this document.
5. Coordinate the replacement runtime settings API with the ACL cutover: old authenticated PUT cannot write after A, new PUT cannot function before RPC. Maintenance window, verify deployed contract before reopening. Check role/tenant/RPC denial/STOP races and no sends. Fail closed; forward repair preferred to restoring browser DML. No blanket rollback or state deletion.
6. After accepted TEST no-send checks, collect representative SOF-109 read/API p95 and browser vitals, queue health and concurrency evidence. Keep SOF-109 and SOF-114 In Progress; SOF-110 blocked until criteria met.

## SOF-109D recovery follow-up
See [legacy inbound recovery review](../sof-109/INBOUND_RECOVERY_REVIEW.md). Evidence is insufficient for blind retry or terminalization. Review-only first-attempt fence and paired unnumbered SQL candidate require acceptance and coordinated promotion; no hosted changes or gate clearance.

SOF-109D2: [review](../sof-109/INBOUND_RECOVERY_REVIEW.md) now includes a paired atomic recovery RPC; require approved database migration before app rollout, no old direct-update fallback. No effect on existing TEST blockers.

SOF-109D3 adds paired review-only inbound generation/settlement candidate and advisory checkpoints. Full external-effect fencing and operator reconciliation remain open; no hosted change.

SOF-109D4 adds review-only inbound Task reply/outcome and budget generation wrappers. Pair after D3; no old application fallback and no hosted changes. Outbound and reconciliation remain gates.

SOF-109D5 adds review-only outbound Run generation, reservation and failure wrappers; pair after D4. Transport reservation/dispatch existing contracts stay authoritative. Legacy caller inventory, outbound model budget and reconciliation remain gates. No hosted change.

SOF-109D6 consolidates the D4 budget candidate into shared Inbound/Outbound generation-aware reserve/release and adds read-only recovery evidence plus operator review protocol. This supersedes the unpromoted D4 budget RPC names; no hosted migration or release authority.

2026-12-12 23:23 UTC repeat observation on pinned TEST: gate remains false, worker paused, outbound enabled, one held legacy inbound Run, no active lease or other unsettled work; one expired budget row on another failed non-task inbound Run. Evidence query observes no local effect linkage for held Run but cannot prove no external effect. Ledger 246 unchanged, A RPC absent, authenticated runtime DML still granted. No changes.

## Full integrated candidate migration rehearsal (review only)
Exact dd5a9e8 all CI green (49039927892/49039928715/49039927895). A's proven local CLI 2.113.0 rehearsal is retained. The full bundle extends the exact 251 baseline by eight byte-identical candidate files in disposable slots 252–259, in B/D/C/claim/atomic-recovery/inbound-settlement/budget-target/outbound order. Only the exact missing ledger set is allowed. Baseline legacy RLS test still runs before B/D/C; all existing candidate smokes and pinned W07 race checks run after the CLI upgrade. Clean reset then verifies complete ledger, effective RLS/ACL/service-only RPCs, identical function-definition fingerprints and targeted post-reset smokes. The separate review artifact includes nine generated files, source commit, original CLI names, Git blobs, SHA256 and success markers only after tests pass. No committed numbered migrations, no hosted changes, no change to SQL behavior. C is included only to test integration; retention/legal approval and individual promotion decisions remain mandatory. This proves local migration mechanics and regression only, not live schema parity or approval. Do not use disposable 251–259 as hosted IDs. New CI pending.

## Verified integrated migration bundle
Exact c10c4f993c722817914097d5ce3ce1d0771e0d6e all CI green: [CI](https://github.com/e-proo/wacrm/actions/runs/49040635763), [Migrations](https://github.com/e-proo/wacrm/actions/runs/49040635755), [integrated](https://github.com/e-proo/wacrm/actions/runs/49040635751). Job 150845931001 explicitly confirms incremental 251–259 upgrade, clean replay, catalog parity and post-reset recovery regressions. Artifact [16644971310](https://github.com/e-proo/wacrm/actions/runs/49040635751/artifacts/16644971310), size 15920 bytes, archive digest sha256:8de01f96c076e5487096acbef0b68209de30dcf512b7d4bc8e23fb9fd8dc8433, expires 2026-12-19 23:35:32 UTC. Verified via CI logs and artifact metadata; archive not independently unpacked. Disposable slots are not approved release versions. Nonfatal cleanup FK diagnostics (consent route membership, connection membership, account owner user) reflect restrictive lifecycle; no cleanup policy change authorized. No hosted mutation.

## Verified 5d9bb27 — canonical RPC and integrated migration evidence
All exact-head workflows passed: [CI 49041934110](https://github.com/e-proo/wacrm/actions/runs/49041934110), [Migrations 49041934115](https://github.com/e-proo/wacrm/actions/runs/49041934115), [Integrated 49041934129](https://github.com/e-proo/wacrm/actions/runs/49041934129), job 150850161414. Fixed fixture-only wrong session argument (event key supplied as session) in 5d9bb27. The actual RPC comparison passed full JSONB/byte parity and rollback catalog/ACL checks; 42 threads, 83 source messages, 82 associated, one unknown, 24 samples per variant/op.

| Operation | Baseline p50/p95 ms | Candidate p50/p95 ms | p95 change | Payload bytes |
|---|---:|---:|---:|---:|
| active_counts | 5.451/5.890 | 5.858/6.274 | +6.52% | 316 |
| active_list | 5.260/5.367 | 5.455/5.528 | +3.00% | 27123 |
| exact_filters | 3.973/4.174 | 3.404/3.853 | -7.69% | 916 |
| unknown_list | 2.661/2.697 | 1.824/1.869 | -30.70% | 882 |

Mixed results, one runner and small synthetic fixture; no claim of general speedup or API/browser SLA. Both small positive deltas under 0.4 ms absolute; not enough evidence to revert the candidate or claim no regression. [Benchmark artifact 16645392004](https://github.com/e-proo/wacrm/actions/runs/49041934129/artifacts/16645392004) SHA256 38575cc0e1b19667b01732b7100a577e083b8790ad37b338ba9d48fd8b39c313. [Integrated artifact 16646010594](https://github.com/e-proo/wacrm/actions/runs/49041934129/artifacts/16646010594) SHA256 78860647bd6279f63bccfa01e7a49ff8b5f8464f501776f68464b7121fef7bde. Logs and artifact metadata verified, not independently unpacked. Expire December 19 2026. New review-only benchmark repeats both ABBA and BAAB on 42 and 402 threads (83/803 messages), 48 warm samples per variant/operation/scale, phase p95 range diagnostic, exact JSON and payload parity, explicit fixture rollback, same immutable 218/250 functions. New CI adds downloaded migration artifact byte/source/hash/manifest/result verification and benchmark artifact round-trip. These are not hosted release IDs, promotion or approval. New exact-head CI pending.

## 2026-12-13 — SOF-114 integrated candidate failure and correction

Exact commit 6584242d94153670b382df0b49f5c686ed63c996: Application CI 49042699252 PASS and Migrations 49042699260 PASS; isolated integrated candidate 49042699259 FAILED at `Rehearse full integrated candidate migration upgrade`. Root cause confirmed in job 150852649587: malformed split tab-delimited `IFS` assignment at lines 150–152 of `plans/sof-114/integrated-migration-rehearsal.sh`, producing Bash `syntax error near unexpected token 'esac'`. The disposable DB reset and earlier SQL race/RLS tests had passed; the new downloaded-artifact verification branch was never reached. Fixed parsing using `tab=$(printf '\011'); IFS="$tab" read ...` and added an early `bash -n` gate for both modified shell scripts before database setup. No hosted database, migration, worker, provider, or application behavior changed. New exact-head CI pending.

