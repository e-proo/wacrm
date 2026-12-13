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

## Verified 05947f3 and disposable fixture boundary
See [Inbox performance acceptance](../sof-109/INBOX_PERFORMANCE_ACCEPTANCE.md) for independent archive provenance/hash verification. Full candidate and exact head CI PASS, TEST gate false. Temporary pinned SOF103 harness cleanup now preserves synthetic consent evidence until the existing clean reset and restores exact prior current policy; asserts synthetic accounts/users/consent/private receipts/policy absent after reset. Upstream pinned harness remains unchanged, no hosted retention or cleanup authority, new CI pending.

## 2026-12-13 — disposable race restoration correction
Exact fd6740b CI 49046153684 and Migrations 49046153683 passed; integrated 49046153691 job 150863928225 failed after the SOF113 lifecycle, SOF114 suppression/dispatch, and SOF103 W07/claim/finalizer races explicitly passed. PostgreSQL reported `syntax error at end of input` at `<> CASE WHEN previous='' THEN 0 ELSE 1 END` inside the new PL/pgSQL IF. Bash syntax gate cannot validate embedded SQL. Replace the unparenthesized CASE with explicit expected and observed bigint counters; preserve both zero/one current-policy invariants, exact previous-policy check, transactional restore and fail-closed exit. No changes to production code, upstream pinned tests, migrations or hosted TEST. New exact-head CI pending; clean-reset/benchmark/artifact verification had been skipped on the failed run.

## 2026-12-13 — verify fixture schema before and after reset
Exact 45e62b2 Application CI 49046655447 and Migrations 49046655514 passed. Integrated 49046655491 job 150865579194 passed the corrected W07 policy restoration, pinned races, recovery, and full reset migrations through 259, but the new fixture absence query referenced `public.agent_task_recipient_consent_events` rather than `wacrm_internal.agent_task_recipient_consent_events` (verified against migration 245 and lifecycle smoke). This was an undefined relation, not residual fixture data. Correct the schema reference. Execute one shared presence/absence query before and after the already scheduled loopback reset, expect false then true, and separately check psql exit status via assignments before testing results, so SQL failure is not mislabeled as retained data. No table, ACL, application, migration or hosted data changes. New exact CI pending; do not infer full acceptance.

## Authorized maintenance checkpoint
See [TEST maintenance checkpoint](../ops-simple-integration/TEST_MAINTENANCE_CHECKPOINT.md): outbound task permission and WhatsApp agent scope disabled via existing audited RPC; task worker remains paused. Hosted ledger unchanged, held Run untouched, conservative gate false. No migration application, no activation and no production work. Exact app/process drain and independent decisions remain.


## 2026-12-13 — TEST maintenance prefix applied
Owner confirmed WACRM stopped. Existing contiguous 247–250 function-only migrations applied on pinned TEST pqirsnfupofhulmewakq and individually verified; exact hosted ledger 20261213010732, 20261213010821, 20261213010831, 20261213010841 (count 180). Six source bodies and service-only ACLs match Git. Eight read-only Inbox smoke cases plus service-role valid actor and denied unknown actor/account checks passed. Full conservative gate remains false, held Run unchanged, no worker/transport invocation or data/retention/activation changes. A/B/D/C and D1–D5 candidates not applied; no application deploy/merge. Scoped pre-change function snapshot is not a full DB backup. See `plans/ops-simple-integration/TEST_247_250_APPLIED.md` for evidence and limits.
