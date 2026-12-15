# TEST schema-only maintenance prefix — 247–250 applied

## Scope and decision
2026-12-13: owner confirmed WACRM stopped and authorized TEST-only isolated no-real-send maintenance. Exact TEST project pqirsnfupofhulmewakq (wacrm test ACTIVE_HEALTHY PG17.11). Engineering decision: apply the existing, contiguous four checked-in function-only migrations as a scoped maintenance prefix, not the integrated release and not a change to its conservative quiescence gate. All four only define functions/grants/comments; no data migration, invocation of mutable worker/transport RPC, W07 publication/activation, new receipt/retention policy or held-Run disposition. No full backup/restore rehearsal available; exact four pre-change definitions, owners, ACLs and comments captured and read back before DDL in [pre-change snapshot](TEST_247_250_PRECHANGE_SNAPSHOT.md), commit d4fd96a, blob c3d87a6aa18de31e00015b74b51741c196b57e94. This is scoped catalog recovery material, not a full database backup. Forward-only corrective migration preferred; no blind restore, ledger repair/reset/drop, or reactivation.
 
Prior verified implementation HEAD 04d07fa (all 3 CI SUCCESS 49047393867/49047393880/49047393896), base bba52fe unchanged. Documentation-only commits followed. Owner stop confirmation plus DB observation (no active clients/leases, unchanged scheduler tick 4497, no enabled task triggers, disabled outbound and channel scope) used for this limited schema-only action; not independent proof of every external process/ingress shutdown. Full rollout remains blocked. Pre-check validated 18 relations and eight named routine dependencies, exact existing function MD5, ACL, owner, absent new 247 RPCs, and ledger tail 246. Rechecked each previous ledger version, exact source blob, disabled flags, no active work/clients, unchanged held state before and after every migration. Used Supabase apply_migration with unmodified tracked file contents; hosted service assigned timestamps. Existing tracked filenames retained; no new migration filenames invented.

## Exact applied ledger
| Repo migration | Hosted version | Source Git blob |
|---|---|---|
| 247_sof103_w07_dispatch_and_preclaim_finalizer | 20261213010732 | a79ce85d30482e11ce0e04496f1477e4722b3719 |
| 248_sof104_atomic_worker_pause_claim_fence | 20261213010821 | 48e047380acf00b76eede0e19734543a60aadc86 |
| 249_sof109_openwa_intake_recovery_prefilter | 20261213010831 | 1cafe90f613df6aba19503f95b641fefd4 |
| 250_sof109_inbox_filtered_directory_reuse | 20261213010841 | 86d8d343e8538b94661ad16f69dc8f68c65c0258 |

Each apply reported success and independent post-entry catalog/ledger check passed. Ledger count 176 -> 180, previous tail 246 timestamp 20261209010541 preserved. Do not reapply these migrations based on numbered-vs-timestamp naming; use this exact mapping.

## Hosted verification
01:09:17 UTC: all six pg_proc.prosrc definitions match the corresponding reviewed Git source bodies (trimmed outer whitespace), postgres owner and exact EXECUTE ACL postgres/service_role only. No anon/authenticated EXECUTE. Config and security mode preserved as reviewed.
| Function | Definition MD5 | Security |
|---|---|---|
| begin_normal_test_agent_task_dispatch_v1 | 065fd047272ca99d01b2290e4f09d384 | invoker |
| finalize_normal_test_agent_task_preclaim_denial_v1 | 188fde8ff5388fb1190e2b4b7eb8ff7c | definer |
| mark_normal_test_agent_task_preclaim_reconciliation_v1 | b069f205fddefad8ec99f927184aab99 | definer |
| claim_agent_run | 21b72a69a672450c53e4a65b64eafff4 | definer |
| openwa_claim_signed_intake_v2 | f8a488ae5014d4efdaf723c3ff06cd69 | invoker |
| inbox_read_filtered_rows | 6e637413285fe6a07818a5d04127d537 | invoker |

W07 lock, worker pause fence and materialized intake eligibility present; redundant directory join absent. 247/248/249 verified hosted definition/ACL/ledger, not live worker/dispatch behavior. Existing isolated CI supplies functional/race evidence, not hosted live send acceptance.

01:09:26 UTC: actual STABLE Inbox page read-only smoke on existing TEST owner and viewer, 8/8 cases: active threads, active counts, unknown threads, tags all; read_only=true for all. Active threads 0, unknown 23, tags 2; no contents or identifiers exported. At ~01:09:50 UTC, separate DO read-only assertion under SET LOCAL ROLE service_role: valid owner/viewer list returned read-only array; nonexistent actor and nonexistent account rejected with expected INBOX_READ_FORBIDDEN / 42501. No synthetic data inserted, no mutating RPC invoked. Not a representative throughput or browser benchmark. Security advisors unchanged: INFO private proof table RLS/no policies; WARN leaked-password protection disabled.

## Maintained safety and remaining gates
01:09:52 UTC: worker paused, outbound false, WhatsApp Agent scope disabled, zero active leases, zero unsettled Tasks/Firings/Outbound. One held legacy inbound Run unchanged (same state fingerprint before and after all four migrations). No disposition, retry, cancellation, terminalization, provider calls, activation, session changes or send. Full conservative gate remains false, no attempt to remove its held-Run condition. Old app/scheduler must remain stopped; 248 does not guard the legacy non-task sweep.
SOF-114 A RPC absent, C receipt table absent, browser runtime INSERT/UPDATE/DELETE remain, A/B/D/C and SOF-109 candidate bundle NOT applied. No full integrated app deploy, merge or Production. No partial ACL cutover with incompatible application. Independent legal/W07, retention/lifecycle (C withheld), held-Run review, actual process/ingress and deployed app/worker evidence, full backup/restore evidence and coordinated release set remain. Do not automatically restore Pilot. Read-only smoke and applied schema prefix advance TEST, but are not full TEST acceptance.
