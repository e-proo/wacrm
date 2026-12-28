# OPS-SIMPLE — Authorized TEST maintenance checkpoint

## Authorization and boundary
2026-12-13: the project owner explicitly authorized TEST-only isolated no-real-send maintenance and preparation of coordinated approved migrations. The authorization does NOT resolve legal/W07 policy approval, SOF-113 retention/lifecycle, disposition of the held Run, actual outbound sends, worker activation, Production, or merge/deployment. Do not infer external reviewer decisions from engineering authorization.

Pinned project `pqirsnfupofhulmewakq` (`wacrm test`, ACTIVE_HEALTHY, PG17.11). Other project not accessed. Exact review HEAD `04d07fa8cdd7fc37188e3b8ac935ee7cf3307624`, base `bba52fe4281d106f73de6069b3dd4100e8f6b0d2`, PR #14 Draft/unmerged. All three exact workflows SUCCESS: [Application](https://github.com/e-proo/wacrm/actions/runs/49047393867), [Migrations](https://github.com/e-proo/wacrm/actions/runs/49047393880), [Integrated](https://github.com/e-proo/wacrm/actions/runs/49047393896). Job 150867988907 verifies prior policy restoration, fixture before/after reset, integrated catalog/regression, 768 RPC samples and archive round-trip. [Review artifact 16647937585](https://github.com/e-proo/wacrm/actions/runs/49047393896/artifacts/16647937585), SHA256 f7a89353f3e91637d6848b0b0cb9781849d408ecbceeabd9b4257e910933f0a1. Disposable 251–259 not hosted migration IDs.

## Maintenance change — applied and verified
2026-12-13 00:59:07 UTC. Exact TEST single account; existing service-only `set_ai_agent_task_test_cutover_mode(account,'disabled','ops-simple-test-maintenance-20261213')` invoked inside a transaction with account-count, policy-row lock, paused worker, no active Run lease, and no unsettled task/outbound/firing checks. Established cutover advisory lock. Verified returned disabled mode, outbound flag false and channel scope disabled; failed invariant would abort. Independently read back at 00:59:18 UTC:
- task_worker_enabled remained false; outbound_task_delivery_enabled true -> false.
- Account WhatsApp Agent scope enabled true -> false; Agent Task cutover pilot -> disabled. Not the OpenWA provider Pilot allowlist, W07 terms/consent, session activation, or Meta/manual transport permission.
- `service_activity_events`: one matching `agent_task.cutover.disabled`, actor_type service, actor_id ops-simple-test-maintenance-20261213, before pilot, after disabled. No fabricated user actor.
- Other runtime policy fields not changed by command: recovery_worker_enabled true, kill_switch false; no worker/provider invocation or send. Do not mistake scoped task gate for all-platform no-send isolation.
- Do not automatically restore pilot or either flag. Resume requires separate approval and current readiness.

## Post-change observation and remaining blocker
00:59:21 UTC: one account and policy, zero missing, worker-not-paused 0, outbound-not-disabled 0, active leases 0, unsettled tasks/outbound/firings 0, unsettled runs 1; conservative quiescence still FALSE. 01:00 UTC recovery evidence: one expired held legacy inbound Run, no local effect evidence, no unsettled task transport, unrelated expired budget row. Kept untouched. Missing local evidence does not prove no external effect. No manual disposition authorized.
Scheduler heartbeat: last start 2026-12-12 19:08:20 UTC, finish/success 19:08:25 UTC, tick_count 4497, no lease, no enabled task triggers. No active DB client at snapshot. pg_cron/pg_net not installed. None of these proves external processes stopped. 1 unarchived Meta, 2 unarchived OpenWA connections; no session/guardrail change.
Legacy base worker calls sweepAgentRuns before per-run recovery/kill-switch checks. Disabling flags alone does not prevent old sweep from requeuing the held Run. Never call a worker endpoint for health validation. No direct Run edits.

## Operational isolation checklist (pending runtime-owner evidence)
Identify exact local/hosted app and scheduler revisions, deployment/image and project binding, without exporting secrets. Local WACRM path is D:\progects\node\wacrm; no OS/process control in this chat. A stale heartbeat or inaccessible localhost is insufficient. Owner/authorized runtime operator must gracefully stop WACRM-specific dev wrapper and self-hosted scheduler (not blanket kill Node/Docker), disable scheduled triggers/invocations and isolate relevant manual/API/webhook automation/agent/broadcast/flow outbound paths at their established host/ingress controls, drain in-flight requests and record proof. Do not start npm run dev on TEST until safe: scripts/dev-agent-task-config.mjs defaults worker modes on for the pinned project; explicit `off` for WACRM_DEV_AGENT_TASK_WORKER, WACRM_DEV_BROADCAST_WORKER, WACRM_DEV_OPENWA_DEFERRED_WORKER, WACRM_DEV_OPENWA_INTAKE_WORKER avoids wrapper polling but is not a global no-send guarantee. Do not start selfhost-test-scheduler (explicit send acknowledgement required). Do not change environment files, credentials, service settings or session lifecycle blindly. Verify exact deployed app and all worker HEADs; external writers and service clients still need review. Confirm restorable backup/snapshot and recovery procedure before schema writes.

## Catalog and migration preparation (not applied)
01:01 UTC: live ledger 176 entries, tail 246 version 20261209010541. 247–250 not in ledger. Actual function definitions: dispatch MD5 3a7238172cd0de94683c00cf1426780a without W07 lock; new preclaim finalizer and reconciliation marker absent. Claim MD5 25df6164e78575bc94c8e15f44d2ad1b without worker-pause fence; intake-v2 MD5 ddecf62f66473558304bdf55c64cc79a without eligibility materialization; filtered rows MD5 decda84ccdb1c9353721ba92f5671610 still joins channel directory. Existing four functions service-only. Runtime A RPC and C receipts absent; authenticated mutation grants remain on runtime, Task, Run, Target and outreach surfaces (exact privileges in prior review).
Pinned order:
| Order | Source | Verified Git blob |
|---|---|---|
| 247 | 247_sof103_w07_dispatch_and_preclaim_finalizer.sql | a79ce85d30482e11ce0e04496f1477e4722b3719 |
| 248 | 248_sof104_atomic_worker_pause_claim_fence.sql | 48e047380acf00b76eede0e19734543a60aadc86 |
| 249 | 249_sof109_openwa_intake_recovery_prefilter.sql | 1cafe90f613df6aba19503e95b641fefd4 |
| 250 | 250_sof109_inbox_filtered_directory_reuse.sql | 86d8d343e8538b94661ad16f69dc8f68c65c0258 |
| Following | A, B, D, C, D1, D2, D3, D4/D6, D5 | exact reviewed manifest; C withheld pending lifecycle approval |

Preserve order, validate source/ledger and actual catalog before promotion. No migration applied in this checkpoint. Existing verified artifact is review-only, not a hosted release package. Approved release names generated with pinned CLI and recorded ledger, not disposable numbers. A/B/D ACL changes require coordinated matching app and known writers; full current app requires C and every new RPC. No full app deployment with C withheld, no ad hoc skipping, no direct browser DML compatibility fallback. If independent decisions delay C, a separately paired reduced release must be reviewed/tested as such, not pretend full acceptance.

## Next gates
1. Actual process/ingress drain and revision proof; backup/restore evidence.
2. Separate authorized held-Run disposition with external evidence; unknown stays held. Preserve conservative gate rather than removing its stale-Run condition.
3. W07/Product/Legal/Security and SOF-113 lifecycle decision; explicit compatible release set. Recheck no-send preflight, source and live schema.
4. Apply approved ordered migrations with post-entry ledger/catalog checks, coordinate application revision, test no-send API/role/tenant/recovery/readiness; no automatic resume.
5. Representative browser/API/worker performance, visual/accessibility acceptance, release review. No Production/live acceptance inferred.

This checkpoint changes only the existing audited Agent Task cutover state in TEST and documentation; no app code, migration, ACL, evidence, queue, session or Production change.


## 2026-12-13 — TEST maintenance prefix applied
Owner confirmed WACRM stopped. Existing contiguous 247–250 function-only migrations applied on pinned TEST pqirsnfupofhulmewakq and individually verified; exact hosted ledger 20261213010732, 20261213010821, 20261213010831, 20261213010841 (count 180). Six source bodies and service-only ACLs match Git. Eight read-only Inbox smoke cases plus service-role valid actor and denied unknown actor/account checks passed. Full conservative gate remains false, held Run unchanged, no worker/transport invocation or data/retention/activation changes. A/B/D/C and D1–D5 candidates not applied; no application deploy/merge. Scoped pre-change function snapshot is not a full DB backup. See `plans/ops-simple-integration/TEST_247_250_APPLIED.md` for evidence and limits.
