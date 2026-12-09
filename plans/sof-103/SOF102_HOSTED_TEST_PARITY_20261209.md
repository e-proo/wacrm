# SOF-102 — targeted hosted TEST schema/caller parity audit
2026-12-09. Source head 0a351ebf11e8e98aca6c36190f2a72b98472f010 (migration 246 exact green); candidate owner review not deployed.
## Verified
Read-only pg_proc catalog comparison: 14/14 SQL routine bodies (trimmed outer whitespace), ordered input argument names, service_role execute and anon/authenticated denial match the source of migrations 204, 245 and 246.
- 204: set_openwa_operational_consent, set_openwa_operational_activation.
- 245: record_agent_task_recipient_consent, inspect_agent_task_recipient_consent.
- 246: agent_task_recipient_consent_status, preview_agent_task_normal_test_scope, preview_agent_task_normal_test_stage, agent_task_normal_test_selected, agent_task_normal_test_reservation_marked, reserve_normal_test_agent_task_outbound_message_v1, claim_normal_test_agent_task_outbound_message_v1, begin_normal_test_agent_task_dispatch_v1, legacy reserve_agent_task_outbound_message, legacy claim_agent_task_outbound_message.
- 12 new functions invoker; 2 legacy retained definer. No elevated browser grants.
- API caller review: W07 policy/activation routes, recipient evidence and consent route, stage/execution adapters, runtime/delivery/worker and canonical recipient resolver. Dynamic RPC arguments are reviewed as explicit branch/spread shapes, not a claim of repository-wide static proof. Current owner-review candidate writer is not in TEST and default-off.
- Hosted rows: worker enabled 0, active outbound 0, outstanding 0, scope 0, markers 0, evidence 0, W07 approved/accepted/activated 0/0/0.
- Previous security advisor findings remain: private Inbox proof RLS without policy (intentional boundary needs explicit review), leaked password protection disabled. Do not alter auth settings as part of scope work.
## Not verified / blockers
- Historical 001–071 ledger gap is not proof of missing DDL or safe history repair; no blanket push. Full app-wide table/column/SQL/caller parity and production comparison not claimed.
- W07 approved registry empty; no legal sign-off, owner acceptance or enrollment. One paused bounded task lacks materialized targets. No live test.
- Independent review, representative local performance benchmark and actual Windows/browser acceptance still open.
- Local browser /agents reports an error page. Local shell/control unavailable in chat. Use the no-worker UI QA launcher on the exact review branch after checking git status; preserve local changes. Do not start scheduler for visual-only QA.

## Extended audit observations
- Compared named caller arguments for 17 installed RPCs (including W07, evidence, reserve/claim/dispatch, Inbox open, completion, denial, reconciliation, run failure and sweep): 17/17 exact parameter-name sets and service-role EXECUTE. Candidate review writer excluded (not deployed).
- 133/133 public and 4/4 private ordinary/partitioned tables have RLS enabled; all 8 stage tables deny browser SELECT/INSERT/UPDATE/DELETE/TRUNCATE.
- Performance advisor: 227 unindexed-FK INFO findings overall, 17 in W07/recipient/scope tables (9 W07, 2 evidence, 6 scope); not all justify an index now. Do not add broad indexes without representative data and write-amplification review. Existing 5 auth_rls_initplan, 54 multiple_permissive_policies, 1 duplicate_index WARN project-wide; none attributed to these eight tables in returned findings. Existing 189 unused-index INFO project-wide. No mutation.
- Read-only EXPLAIN ANALYZE on hosted TEST (one sample each, no actual sends or writes): worker policy 1.172 ms execution (1 row), queued outbound 0.706 ms (0), account outstanding 1.020 ms (0), latest recipient consent 2.050 ms (0). Planning 0.475–5.050 ms; shared reads 0. These are low-load catalog/data snapshots, not application p95, not a representative load benchmark.
