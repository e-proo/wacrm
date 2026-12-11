# SOF-114A — runtime-policy write boundary (review candidate)

**Status:** draft review branch; isolated parser tests 30/30 passed and standalone strict TypeScript check passed in the preparation environment. Application CI passed on initial draft commit 57778ad (run 48885306883). Disposable SQL candidate verification, full caller classification, and acceptance are outstanding. **DO NOT MERGE OR DEPLOY.** The new route requires the candidate RPC, which is intentionally not an active migration. No database migration, worker or provider invocation is authorized.

## Source and evidence
- WACRM baseline `refactor/service-platform-v2` @ `bba52fe4281d106f73de6069b3dd4100e8f6b0d2`. PR #10 head `d3525cdead1863fb892e6253efc3ee524360eafd` is unmerged; its STOP-only route and migration 248 are separate prerequisites for the integrated control contract. Base worker route **still supports start**; this candidate does not change it.
- Pinned Supabase TEST `pqirsnfupofhulmewakq`, prior read-only inspection: runtime policy has authenticated INSERT/UPDATE/DELETE table privileges and worker column INSERT/UPDATE; membership RLS allows admin/owner writes, no enforcing trigger. Service-role has profile SELECT/UPDATE (for row lock), policy INSERT/UPDATE and event INSERT. SQL catalog pattern scan identified 29 direct writer functions in public/private schema; each denies authenticated EXECUTE. This is a textual inventory, not an exhaustive dynamic SQL or dependency analysis.
- The runtime-policy route was the identified authenticated writer: `ctx.supabase.from('ai_runtime_policies').upsert(...)`; it read/merged previous values, so concurrent settings edits could lose updates. Existing `set_agent_task_worker_enabled` writes the control event. `set_ai_agent_task_test_cutover_mode` is a separate service-only RPC and must be preserved.
- Tasks: existing create, pause, resume, close, pending edit, claim/release/sweep/finalize RPCs. Coverage/promotion services and scheduled trigger worker use existing services and tenant-scoped reads. No direct authenticated task writer found in selected files; full checkout scan required.
- Runs: dispatch/recovery use service-role writes; Run GET reads under RLS. Retain existing create/claim/settle/budget/reconciliation RPCs. No claim that every writer was identified.
- Outreach controls: migration 111 grants authenticated INSERT/UPDATE/DELETE to admin/owner under tenant RLS. No application writer found in selected source and no textual SQL writer matched. Do not revoke before mapping legitimate opt-out and suppression lifecycle; separate audit and controlled mutation design required.
- Outbound messages: browser mutations already denied. No changes.

## Candidate changes
1. Runtime API keeps GET, admin authorization, rate limiting and response shape. PUT accepts the existing nine settings only, rejects unknown/protected fields (intentional stricter contract), sends trusted server context to service-only RPC. No direct authenticated upsert. Parser covers explicit null, false, zero and numeric range.
2. RPC revalidates account/actor against current profile membership, locks profile while processing, allows only known fields and atomically updates current row. Existing worker/outbound flags, budgets not exposed by this API and trigger caps remain untouched. Explicit new-row initialization is worker=false and outbound=false, with an initial disabled control audit event. **This differs from historical worker default true for newly provisioned policy rows, and is a review decision across environments; no global default or existing rows changed.** Legacy missing-row semantics in other services remain out of scope and must be reconciled with 248.
3. Candidate SQL revokes only runtime-policy browser DML, including explicit column grants, retaining read RLS and server writer privileges. No other table grants changed. Deploy schema+application together only after controlled TEST approval; between changes old API would fail closed, not silently change a policy. Do not ship new RPC without its ACL restriction and route, and do not activate any worker.
4. Ordinary settings preserve updated_by/updated_at; existing worker audit path remains separate. No new queue, scheduler, provider, or audit store.

## Files and use
The SQL is deliberately outside `supabase/migrations`. Generate an additive migration using the project's pinned CLI only after independent review. Do not apply to hosted Supabase. Existing migrations remain immutable. The SQL is not included in active migration replay in this draft.

- `src/lib/ai/runtime/runtime-policy-patch.ts`: pure validation.
- `src/app/api/ai/runtime-policy/route.ts`: replacement candidate for existing route.
- `src/app/api/ai/runtime-policy/route.test.ts`: Vitest route tests.
- `tests/runtime-policy-patch.test.mjs`: isolated Node test, 30/30 previously passed.
- `plans/sof-114/runtime-settings-smoke.sql`: rollback-only local smoke requiring two fixture accounts plus admin and agent/viewer. Prepared, not executed.
- `scripts/sof114-inventory.sh`: read-only git grep for full local inventory. Syntax checked; not run against a full checkout.

Run isolated test: `node --experimental-strip-types --test tests/runtime-policy-patch.test.mjs` (Node 22). Strict check: `tsc --strict --noEmit --target ES2022 --module ESNext src/lib/ai/runtime/runtime-policy-patch.ts`.

## Gates before merge / application
- Full tracked and runtime writer inventory on exact integrated HEAD; classify dynamic clients, SQL/fixtures, generated types, external consumers, API payload compatibility and current role grants. Confirm candidate handles actual UI payload and existing route tests. Complete Task/Run lifecycle and outreach suppression audit before separate narrowly scoped ACL changes. Do not label SOF-114 complete with runtime slice alone.
- Review SQL with actual PostgreSQL clean migration replay; run SQL smoke for each role (owner/admin/agent/viewer), cross-account, first-row disabled provisioning + audit, authenticated direct DML and allowed API. Test two independent DB sessions: STOP vs settings update, disjoint settings writes, first-row race, membership revocation. No live send. Verify service_role and all other legitimate paths including cutover, agent recovery, task create/edit/stop and suppression. Revalidate RLS/ACL and Security Advisors afterward in explicitly authorized TEST.
- Integrate PR #10 (STOP-only API + 248) and PR #9 (247), verify exact merged HEAD CI, migration ordering (hosted 245/246 ahead of base), rollback plan, owner and W07 gates. Do not apply migrations or merge without authorization. If a deployment fails, stop and reconcile; prefer forward fix; do not restore unsafe browser grants as a routine rollback.
- SOF-102 and SOF-114 remain open.

## Follow-up verification (draft only)
A dedicated PR workflow runs the isolated parser tests, captures tracked reference inventory as a private repository Actions artifact, replays the existing baseline on a disposable runner, and loads the **unnumbered candidate** into that loopback database only. It exercises owner/admin and agent/viewer authorization, cross-account denial, direct DML/RPC rejection, first-row disabled initialization/audit, and real two-session first-row and STOP/settings ordering. No hosted project URL, hosted credentials, provider, scheduler, or task worker is used. A historical enabled flag is simulated only on the disposable fixture to verify STOP. Results must be checked on the exact new head; starting a job is not a pass. Membership-revocation race and integrated 247/248 remain outstanding.

The existing `supabase/ci/agent-task-rls-smoke.sql` explicitly expects an owner to update their own Task and authenticated SELECT+UPDATE on Runs. This is a deliberate legacy test contract, not proof of safe state transitions. Do not silently change those privileges or weaken the test: inventory callers, decide legitimate edit commands vs state transitions, and replace the old assertions with role-scoped behavior tests in a separately reviewed slice.
