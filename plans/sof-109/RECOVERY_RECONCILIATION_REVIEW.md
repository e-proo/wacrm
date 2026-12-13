# SOF-109 — Recovery reconciliation review protocol

Review-only, no operational authorization. Pinned TEST project `pqirsnfupofhulmewakq`. Do not use against Production. Run `recovery-evidence-preflight.sql` and the existing `../sof-114/runtime-rollout-preflight.sql` read-only before requesting a controlled change. Aggregate results contain no IDs or payloads and are not proof of quiescence or no effects.

## Classification and ownership

| Observation | Owner / next decision |
|---|---|
| Legacy inbound expired/missing claim or queued prior attempt | Operator reconciliation, not automatic replay. |
| Task-backed Run with reserved/sending/sent/reconciliation reservation | Existing Task transport reservation/ACK/reconciliation contract, never a second generic send. |
| Task-backed Run with no reservation | Review current generation, Task/Target lifecycle, model/tool/business effects, and no-send proof; existing recovery only when accepted under its contract. |
| Budget reservation expired or attached to a held run | Keep existing TTL and inspect generation; absence or expiry is not proof the model never ran. |
| Local message/provider identifier or correlated business event exists | Check exact account, conversation, connection, dedupe key and delivery evidence; a provider identifier is not delivery proof. |

## Required evidence before resolving a held Run

1. Verify exact deployed app/worker revision, TEST identity, account/run and conversation scope; ensure approved maintenance controls stop new relevant claims and effects. Aggregate snapshots alone are insufficient.
2. Authorized operator privately reviews the exact Run's immutable claim/audit, worker process/request logs, tool attempts and business outcome links, budget and circuit evidence, correlated outbox, local message and transport reservation/ACK/provider records. Do not export raw message content or secrets. Retain evidence reference and time window in the approved audit record.
3. Distinguish confirmed no-effect, confirmed effect, and unknown. Missing local rows or started_at does not prove no effect; a lease expires even if an external request remains in flight. For unknown, keep hold and escalate; no replay, terminalization or session changes without explicit approval.
4. Decide disposition with owner and authorized reviewer: confirmed external effect -> reconcile without sending again; confirmed no-effect -> review a bounded, idempotent retry design under a new authorized generation, not an ad hoc reset; unknown -> continue hold. An approved manual transition must atomically verify exact current generation/state, account, evidence and audit; no direct DB patch to bypass the fence.
5. Re-run snapshots and verify ledger, audit, no new sends/claims and agreed TEST gate. Separate authorization for migrations, worker enablement, actual sends and Production.

No operator write RPC, release policy, audit evidence retention duration or blanket retry mechanism is introduced here. The existing stale legacy run is deliberately untouched. External logs/provider evidence and Product/Legal/Security approval remain required. The new candidate RPCs are review-only and not currently present in hosted TEST.

## Hosted TEST observation (read only, 2026-12-12 23:22–23:23 UTC)
Exact aggregate evidence query: one held legacy inbound Run (claimed, expired lease); zero started markers, non-created/claimed audit, tool attempts, business outcome links, linked local/provider identifiers, correlated business outbox, budget or circuit evidence, or Task outbound reservations for that held Run. No local effect evidence observed does not establish no external effects. No unsettled outbound reservations. One expired budget row belongs to a different non-task inbound Run already failed; no active budget rows. Existing rollout snapshot: one account, worker paused, outbound flag still enabled, zero active leases, one unsettled Run, zero other unsettled work, gate false. Last ledger 20261209010541 (246); browser runtime DML remains granted and A RPC absent. No changes, retry, cleanup, provider IO or worker invocation. External worker/provider evidence and explicit operator decision remain missing.


## 2026-12-13 — independent recovery feasibility
Owner-confirmed stopped TEST, pinned pqirsnfupofhulmewakq, ledger 250 / 20261213010841 (180 entries), paused worker/outbound disabled. Exact reviewed D1–D5 SQL bodies (five files, 13 functions including replacement claim) executed within one explicit rollback-only transaction at 01:15 UTC, bounded 2s lock/30s statement timeout. Verified service-only EXECUTE, invoker except existing claim, A/C absent, 13/13 missing-account/run no-op/denial assertions as service_role. No real Run ID or fixture insert, no provider/worker invocation. Independent post-ROLLBACK observation confirmed all 12 new RPCs absent, claim MD5 21b72a69a672450c53e4a65b64eafff4 unchanged, held state unchanged, ledger 180 unchanged, flags preserved. Not a migration or positive-path/worker acceptance. Add independent disposable CI 250 -> D1–D5 upgrade and clean replay with existing recovery/crash/audit/generation smokes, unchanged legacy table ACLs, pinned CLI 2.113.0 generated review provenance, full baseline reset before original A/B/D/C integration. No active migration or app changes, no partial deploy of full integrated app. New CI pending; promotion/paired runtime and independent decisions remain.
