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
