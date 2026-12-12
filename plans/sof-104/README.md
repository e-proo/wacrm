# SOF-104 — observed readiness foundation

Read-only contract only. Existing scheduler heartbeat remains the source of runtime observations. No second scheduler, queue, lease or start action. A nominal status does not authorize sending; Pilot off is an independent mode, not a failure. Unknown observations are displayed explicitly. Existing worker controls and reconciliation remain authoritative.

## RPC and ownership audit — 2026-12-09

- `set_agent_task_worker_enabled(account_id, actor_user_id, enabled)` is a SECURITY DEFINER, service-role-only RPC. The authenticated API checks `agents.manage_tasks`, supplies the account and actor from the server auth context (never from the request body), updates the durable account switch and appends `ai_agent_task_worker_control_events`.
- The RPC itself does not authorize an end-user actor; that trust boundary is the server route. Keep the RPC unavailable to browser roles and do not call it from a client.
- Migration 169 wires `task_worker_enabled=false` into `claim_next_agent_task`, trigger firing claims and scheduled firing materialization. Migration 248 also adds a policy-row lock to `claim_agent_run` for task-backed runs, serializing the outbound claim with the same account policy row updated by STOP. A claim that acquires the lock first is already in flight; a STOP that commits first prevents the later claim. Neither path stops the shared process, revokes an existing lease, cancels a running task, or terminates an already-started provider operation.
- Per-task `pause_agent_task` updates the Task row to `paused`; both reservation and transport-claim RPCs lock the Task row and require `status='running'`. Thus a pause that commits before the transport claim prevents the reservation from entering `sending`; if the transport claim wins the Task-row lock first, that send is already in flight and must settle/reconcile. `resume_agent_task` returns the Task to `queued`; the account-level claim switch still gates the next Task claim.
- Migration 169's `admin_close_agent_task` locks the task, runs, outbound messages and targets; it refuses closure while runs are claimed/running or outbound/target state is sending/reconciliation. It cancels only queued/reserved work. This is a terminal close operation, not graceful drain.
- The local `dev-with-agent-tasks.mjs` wrapper starts the Next.js process and, only on the pinned TEST URL with the configured local mode, polls `/api/internal/ai-agent-task-worker` every 15 seconds. That endpoint runs trigger, task and outbound stages with bounded per-stage work. This is a process-level opt-in, separate from the per-account database switch; a process may poll while an account is paused.
- SCH-4 (migration 192) owns one global TEST scheduler heartbeat with a database lease. `begin_agent_task_scheduler_tick` fences concurrent HTTP/local ticks and uses a bounded lease (90–300 seconds; default 120); `finish_agent_task_scheduler_tick` accepts results only from the current unexpired owner. This identifies a lease owner UUID, not the physical host/process (Docker, Windows, or GitHub).
- Ownership is layered, not a single worker lease: scheduler tick UUID lease, Agent Task row lease, trigger-firing generation lease, Agent Run lease and outbound reservation lease. Each has its own owner token and recovery boundary. Do not infer the physical process or claim a unified owner from the heartbeat alone.
- Read-only TEST inspection confirmed the prior `claim_agent_run` definition did not itself check `task_worker_enabled`; the outbound worker only checked the flag earlier in application code, leaving a check-to-claim race. Migration 248 now locks the account policy row in the claim RPC so it serializes with the existing STOP update. The migration is source/CI-only in this work; it has not been applied to hosted TEST.
- Migration 193 reaps exhausted trigger-firing leases only after the retry limit; it does not replay provider sends. Existing outbound reconciliation remains a separate owner/path.
- The account-level readiness projection intentionally does not invent a single session state: one account may have multiple connections. Session readiness must be projected against the selected connection/task context before it can be displayed as a task-level result.

## Outbound state observation

The status API reads `ai_agent_task_outbound_messages` under the authenticated account scope. It reports `reserved` as queued, `sending` as in-flight, and `requires_reconciliation` separately. These are reservation/message states, not Agent Run states. The scan remains bounded at 1000 rows and reports truncation rather than implying exhaustive counts. It never retries or changes any reservation.

## Safe control contract

The readiness endpoint now supports emergency `stop` only. `start` is rejected with `RESUME_REQUIRES_CONTROLLED_ROLLOUT` because it can release queued work and is not a read-only readiness operation. The panel does not offer an implicit resume action while the durable account switch is off.

`stop` is a durable account claim pause, not a process stop or drain. It preserves current in-flight and uncertain outcomes for their existing execution/reconciliation paths. Do not claim that it cancels active tasks or immediately prevents every already-running task from dispatching a later item until the outbound claim path is verified against the final integrated branch.

## Verification and remaining acceptance

- Route tests cover TEST-only gating, authenticated tenant scope, heartbeat-read failure, account-scoped audited stop, rejection of start, and rejection of unsupported actions. Migration 248 is additive; the operator-controls and crash-recovery SQL smoke tests assert the claim fence and verify a paused account cannot claim a task-backed outbound run.
- Readiness tests cover stale/missing heartbeat, account permission blockers, session/task signals in the pure evaluator, and unknown policy observations.
- Still required before declaring SOF-104 accepted: integrated outbound claim-path audit; connection-scoped session projection; explicit Pause/Resume/Drain state contract; concurrency/race tests against real SQL RPCs; owner/restart/recovery runbook; TEST no-send acceptance. No worker was enabled, no database mutation or send was performed by this change.

Next: implement any broader control only after the integrated branch confirms one execution owner, safe in-flight semantics and an audited server authorization boundary. Never create a second worker or scheduler.
