# TEST recovery prefix 251–255 — applied and verified

## Boundary and exact source
2026-12-13, pinned TEST project `pqirsnfupofhulmewakq` (`wacrm test`, ACTIVE_HEALTHY). Owner authorized isolated no-real-send TEST maintenance and confirmed WACRM stopped. This is an independent schema-only recovery prefix, not integrated application acceptance, W07 activation, SOF-113 policy approval or held-Run disposition. The independent 250→D1–D5 and full integration workflows passed at a0df5df and again for the actual tracked 251–255 at `33bc98196157d2fffcc0fb7fe109d394ab643400`: [Application CI](https://github.com/e-proo/wacrm/actions/runs/49051072547), [Migrations](https://github.com/e-proo/wacrm/actions/runs/49051072563), [Integrated](https://github.com/e-proo/wacrm/actions/runs/49051072507), job 150880029397. The latter includes tracked upgrade/clean replay, positive recovery and crash cases, fault rollback, stale-generation and terminal-audit checks, legacy ACL preservation, clean 255 restoration, downloaded recovery archive source comparison, A/B/D/C rehearsal at disposable 256–259, and full integration regressions.
- [Tracked recovery artifact 16648982765](https://github.com/e-proo/wacrm/actions/runs/49051072507/artifacts/16648982765), SHA256 f3a0988c39762d45e829d79c4e168f25cd5b8f31e6bdcd62a92d46b5d3b8ba42.
- [Remaining review-only A/B/D/C artifact 16649273367](https://github.com/e-proo/wacrm/actions/runs/49051072507/artifacts/16649273367), SHA256 a526bc3791c3cf485005a1514ab3f159f2c46bc4c6ef0746f62f4781c9105099.
Both artifacts verified by CI round-trip; archive digests and logs reviewed, not independently unpacked in this session. Expire 2026-12-20 UTC.

## Preflight and applied hosted ledger
At 01:33:35 UTC preflight verified exact project, ledger count 180 / tail 250, one account and policy, worker/outbound false, WhatsApp Agent scope off, no active Run lease, no unsettled task/firing/outbound, unchanged scheduler tick 4497/no lease, no active DB client at the sampled checks, unchanged held Run fingerprint, new 12 RPCs absent, A/C absent. Existing claim catalog definition MD5 21b72a69a672450c53e4a65b64eafff4, postgres owner, service-only EXECUTE, null comment, corresponds to previously applied 248. Its pre-change definition is preserved by migration 248 and prior catalog readback. This is limited catalog recovery material, not a verified full backup/restore. D1–D5 add 12 functions and replace one; no business data migrations, new tables or browser table ACL changes. Prior 01:15 rollback rehearsal already validated the exact source on this TEST.

Applied with Supabase apply_migration using exact tracked Git bodies, ordered, checking source blobs and maintenance/ledger/held-state invariants before and after each entry. Actual assigned ledger versions:

| Repo migration | Hosted version | Git blob |
|---|---|---|
| 251_sof109_inbound_recovery_claim_review | 20261213013416 | f438757fbab302e5ea36072bbd781328199f37c2 |
| 252_sof109_atomic_recovery_review | 20261213013426 | 2a4385192687365cce8a2cf55fca25ec545caee0 |
| 253_sof109_inbound_execution_fencing_review | 20261213013435 | 12324afcd36687bc44dfcbaaa0ea8de65f57e04b |
| 254_sof109_task_budget_fencing_review | 20261213013445 | b996db0e0958cf8c760aa623e4c18c857de891b2 |
| 255_sof109_outbound_run_fencing_review | 20261213013454 | 3608183d9a2620d1c131256746df6ae81b51647d |

All five apply calls returned success. The combined tool-call budget ended after the fifth apply; a separate independent query at 01:35:22 UTC confirmed final ledger 185 entries (prior 180, previous 250 preserved), all 13 function bodies exactly matching reviewed Git (outer whitespace trimmed), postgres owner, ACL exactly postgres/service_role EXECUTE, no authenticated/anon EXECUTE, 12 SECURITY INVOKER and existing claim SECURITY DEFINER. No repeat application. Repo sequence numbers are not hosted versions; use the mapping, never repair ledger or push mixed versions blindly.

## Exact final function fingerprint
| Function | Definition MD5 |
|---|---|
| claim_agent_run | 2018917e82682a3ee7ea2680ba37fef6 |
| recover_expired_agent_run_v1 | be2cd7f2a1e2677e8051a785293fa1fd |
| claim_inbound_agent_run_v1 | 545fea300e7972e21fc6f93cdf305f1f |
| is_inbound_agent_run_claim_current_v1 | 6de06d5eb207be1fa4ebad507b62cd28 |
| finish_inbound_agent_run_v1 | 873aa45d5d1befae5e2258475df4c956 |
| reserve_agent_run_budget_fenced_v1 | dd6c483a3450c8b28f603fa54b83b6b4 |
| release_agent_run_budget_fenced_v1 | 516ca6879ddcc4bcfc34a847636a8028 |
| record_agent_task_target_outcome_fenced_v1 | 9044660588c94a6ae9ba8d3f917d0aa6 |
| complete_agent_task_reply_turn_fenced_v1 | c1849cc1a4477eaf31cd4079ad0c81ad |
| claim_outbound_agent_run_v1 | d3c71f984b445ea8132def57326f3e91 |
| is_outbound_agent_run_claim_current_v1 | 4e14881a73cbfbac02c89ad033c72e86 |
| reserve_outbound_agent_run_fenced_v1 | e5ac194e39a14c87cb766b588b815685 |
| fail_agent_task_outbound_run_fenced_v1 | 43c7524fe24f301f1acf724bebcc11dc |

## Hosted negative/no-op regression after application
One explicit rollback transaction, lock timeout 2s, statement timeout 20s, absent account/run UUIDs verified absent before any calls, actual SET LOCAL ROLE service_role: 13/13 assertions passed (first claim, atomic recovery, inbound claim/check/finish, budget reserve/release, target outcome/reply, outbound claim/check/reserve/fail). All returned expected null, false, claim_lost or AGENT_RUN_CLAIM_LOST; no real Run ID used, no provider effect or fixture inserted. Full positive/race/audit fault coverage remains disposable CI evidence, not hosted worker acceptance. Table ACL/RLS fingerprint on five runtime/Task/Run/Target/outreach tables unchanged. Held legacy Run fingerprint unchanged, no disposition. Security advisors unchanged (private proof table RLS/no policy INFO, leaked-password protection disabled WARN). Prior 247–250 applied mapping remains in TEST_247_250_APPLIED.md.

## Additional A/B/D feasibility on actual 255 (NOT applied)
At 01:36:48–01:36:53 UTC executed exact unpromoted A/B/D sources (edd31c4a767492b971b92ab4b685de2a3a76c41a / f3f97472cff139fa4e75fe9e33d0e12d15156d36 / 5b0c7167737583a917fe124a21139ce204b1eb22) in one explicit rollback-only transaction, 2s lock timeout, 25s statement timeout. No C source or receipts installed. Verified four tables retain authenticated SELECT, RLS and service SELECT/INSERT/UPDATE; no browser/anon INSERT/UPDATE (including column privileges), DELETE/TRUNCATE. A RPC service only; wrong actor and wrong account denied with 42501, protected task_worker_enabled rejected with 22023 before update. Actual authenticated SQL UPDATE WHERE false on each of four tables denied with insufficient_privilege. No real policy field edited and no fixtures inserted. Outreach legacy ACL unchanged and C absent. Independently verified before/after equal runtime policy, table and column ACL fingerprints (including profiles), held Run state, original 255 claim, ledger 185, A RPC absent and C receipts absent. Rehearsal is narrow negative/ACL feasibility only, not approved durable promotion or actual app compatibility.

## Remaining release gates and explicit decisions
The source `src/app/api/ai/runtime-policy/route.ts` PUT uses A RPC; old API uses direct authenticated DML. The source `src/app/api/agent-tasks/outreach-suppression/route.ts` POST uses C RPC; without C it returns unconfirmed error. Do not deploy full review app with missing A/C, or apply browser ACL revocations without compatible app and external writer review. A/B/D remain unnumbered; C remains withheld pending W07/legal and SOF-113 lifecycle approval. No real sender, retention deletion, re-consent or activation approved. Separate reduced release requires explicitly reviewed matched app, contract tests and no-send isolation; do not remove suppression functionality to bypass approval.

D1 DB claim fence is now present but old runtime sweep can still requeue held legacy rows (even if it cannot re-claim them). Keep app/schedulers stopped; exact new runtime revision is not deployed or accepted. Keep full conservative gate false until independently approved held-Run handling, actual external process/ingress isolation and backup/restore evidence, compatible application/worker rollout, representative API/browser/worker and visual QA. No auto-resume Pilot. Full TEST/live/Production acceptance not complete, PR #14 Draft/unmerged. No Production work.

Latest 402-thread synthetic benchmark p95 baseline→250: counts 27.472→27.309, active list 25.573→23.897, exact filters 6.318→5.611, unknown 5.009→4.189ms; 768 total samples, JSON/byte parity. These are not real API/UI performance metrics. No speculative SQL optimization justified.
