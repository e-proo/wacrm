# SOF-114 — independent A/B/D promotion preparation (REVIEW ONLY)

Source: integrated draft PR #14, starting HEAD `95afd2c28746a44e72cb41e927e8daeff024d2b2`; base `bba52fe4281d106f73de6069b3dd4100e8f6b0d2`. All three exact starting-head workflows succeeded: 49052793100 / 49052793095 / 49052793101. TEST recheck 2026-12-13 01:55 UTC: pinned `pqirsnfupofhulmewakq`, ledger 185/tail 255 (20261213013454), worker/outbound disabled, 0 active leases, 1 held legacy Run, conservative gate false, A/C RPCs and C receipt table absent. No hosted write.

## Review scope
| Order | Existing candidate (unchanged Git blob) | Paired application contract |
|---|---|---|
| A | runtime-settings-candidate.sql — edd31c4a767492b971b92ab4b685de2a3a76c41a | Runtime-policy PUT uses trusted server account/actor, strict partial patch and service RPC; existing flags preserved, new row disabled and audited. Old PUT uses authenticated upsert and cannot work after ACL cutover. |
| B | task-run-control-candidate.sql — f3f97472cff139fa4e75fe9e33d0e12d15156d36 | Existing server lifecycle/create/dispatch/recovery commands; read-only browser RLS preserved; no direct legacy client state writes. |
| D | task-target-control-candidate.sql — 5b0c7167737583a917fe124a21139ce204b1eb22 | Existing scoped target resolution and lifecycle services; direct browser target changes denied. |
| C (withheld) | outreach-suppression-candidate.sql — 3d9f6947750aeac0ddd286c782877db5a8356b5a | Current integrated POST uses record_agent_outreach_suppression_v1. No fallback, no false success, no retention or release/re-consent approval. |

CI now verifies the independent prefix before C is even generated: A incremental/clean replay and two-session races remain; B/D upgrade from A; complete ordered local ledger; no C RPC, receipt table or 259 ledger entry; unchanged legacy suppression table/column ACL and RLS policy fingerprint captured before A; tracked 251–255 function/ACL fingerprint compared directly to the recovery-only baseline on both paths; full A/B/D + recovery RPC ACL/body fingerprint parity, real isolated role/lifecycle and recovery smokes before and after clean replay; separate three-file artifact, downloaded source/manifest/digest/result verification before continuing the existing full A/B/D/C workflow. Disposable slots 256–258 are NOT approved repository or hosted migration allocations. The previous full integrated suite and separate C policy tests remain required. New exact-head CI must pass; no claim of verification until then.

## Paired release decision (not approved)
A/B/D alone is not sufficient to deploy the full integrated app: C POST would return unconfirmed failure with missing RPC. Do not ship or silently hide that feature, create receipts early, broaden browser writes, or infer legal approval. Prefer a coordinated complete release after C lifecycle decision. If a reduced release is required, produce and review a distinct matching app revision preserving prior suppression behavior, including inbound opt-out/external writers and denied delivery. No fallback direct DML for A/B/D. Added explicit mocked API regressions for PGRST202/42883 missing A/C RPC (500, no retry, no direct runtime DML, no success). Current branch remains draft, no activation or send. The independent schema artifact is preparation, not an app release.

## Remaining operator evidence
- Exact deployed app/worker/scheduler identities and external REST/service writer inventory, actual process/ingress drain; stale DB heartbeat/zero leases alone insufficient.
- Restorable backup and tested restore/forward remediation; no blind ACL rollback.
- Separate W07/Product/Legal/Security and SOF-113 decisions, initial-row/strict patch and writer compatibility approval; independent held-Run disposition with external effect evidence (unknown stays held).
- After approval, allocate only the exact reviewed ordered migrations, verify catalog/ledger after each and coordinate application rollout; no-send role/API/browser/worker acceptance before reopening; separate live and Production authorization.

No business schema, active migrations, runtime/API or hosted state changed by this preparation.

## 2026-12-13 — independent CI accepted
All three workflows SUCCESS at bba99f6 (49053875153/49053875131/49053875138). Job 150889091033 confirms the independent A/B/D artifact round-trip and full C suite. See [staged cutover packet](ABD_CUTOVER_PACKET.md) for pinned source, original CLI names, actual TEST baseline and offline before/after checks. No durable allocation or approval inferred.
