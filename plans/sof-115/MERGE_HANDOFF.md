# Agent Tasks & Approvals — no-send merge handoff

This is a review handoff, not merge or deployment permission. The work branch target remains `refactor/service-platform-v2`. SOF-115 is a separate stack on PR #14 (Draft PR #15). No active migration, hosted setting, Worker execution or provider invocation belongs to this handoff.

## Gates and exact scope
- The cleared evidence on `543e82de41630e7147ed6961aeb5bef72c098874` was application, baseline migration replay and full disposable PostgreSQL: standalone signed Meta/OpenWA ingress and new-only release. Do not copy those greens to the final-fence commit.
- The new review RPC is an **additional veto** for already-marked Normal TEST Agent Task text. It executes the existing one-shot function in a subtransaction and rolls back its start marker when the provenance check vetoes. Prior SOF-104, W07, ownership, session, consent and marker outcomes remain authoritative, including unknown/duplicate outcomes. No default activation and no silent fallback on RPC errors.
- A phase/recipient explicitly denied by the existing pipeline remains denied. This final veto does **not** convert a shared suppression denial into a permission. The release receipt has no effect on shared suppression, so direct/REST/template/broadcast/automation/replies keep their old behavior.
- Other scheduler and provider paths are not assumed covered by the marked Normal TEST callback. Do not claim dispatch of new Agent Task text after a release until scoped reserve/claim and final checks agree without bypassing current consent and scheduling protections. Scope-excluded delivery is deferred, not a reason to remove an existing guard.

## Draft stage: reserve / claim linkage
- With the existing review switch explicitly enabled on the exact pinned TEST project, the Task text runtime requires the server-owned Run attempt for reservation, uses scoped reserve and claim wrappers, and never falls back to a legacy RPC when provenance or outcome is unconfirmed. The default path remains unchanged with the switch off.
- The approved authority is run first inside a subtransaction; rejection of old or unverified work rolls back a provisional reservation or claim. A previously sent/sending/ambiguous result is not relabeled unsent. Marked claims retain their existing finalizer. An unmarked reserved row cancelled after a confirmed old-work veto is never returned as a claimed row.
- A scheduled Task's draft evidence is bound to its original firing ID, source key, original due time and the durable association to the Task. Updating the due time, rebuilding a retry or changing provider session does not mint a fresh occurrence. Work absent after release is deny-first if it lacks proof. Normal TEST keeps its existing atomic final veto; unmarked Task text uses a separate internal-only provider callback that adds an exact route/lease/cutover check immediately before dispatch, with existing adapter gates left in place. Deferred direct, REST, template, broadcast and automation callers do not pass that callback.
- This is a review-only veto, **not** permission to bypass shared suppression. An approved Task-only new-work exception across the underlying shared suppression predicates remains a separate implementation/acceptance gap where that projection still denies. Do not enable hosted flags before compatibility and signed-in no-send acceptance.

## Before asking to test TEST
1. Confirm exact PR #14 and #15 refs, dependency order and exact-head application, migration and disposable SQL results, including the rollback marker test. Merge simulation only; no main.
2. Align approved scope-specific SQL with the actual TEST ledger; confirm the reviewed app and SQL, backup/restore evidence, no-send controls, disabled Workers and no queued or ambiguous real work affected. Keep staged release switches off unless authorized in the appropriate disposable path. Do not infer TEST write approval from a green CI.
3. Separate approval checks: staff/draft allowed by existing configured roles, only the owner can approve the covered scope, modification of recipient/channel/purpose requires a fresh review. Distinguish Pilot, consent and owner review in the same fixture. Confirm queue control labels do not claim authorizations that are still denied.
4. Only after pairing and approval, accept with synthetic fixtures and provider adapters that cannot send: signed new inbound after suppression; release of new work only; old queued/known-unsent/replayed occurrences stay denied; forged/late inbound denied; existing account, W07, consent and worker-lease restrictions preserved; no transmitted or retried message. A legacy path, ordinary template or direct send must not acquire authorization from the new receipt.
5. Record the exact SHA, environment identity, reviewer, rollback outcome, proofs for approvals and zero sends in SOF-110. Diff against the work branch again. Only then consider a merge in the agreed order; no automatic merge from this document.

## Stop conditions
- The marker persists after a proved pre-provider veto.
- A deployment requires relaxing shared suppression for deferred paths, or permits scope based on a browser timestamp or an old queue item.
- Dependency C or another reviewed RPC is missing, TEST has unidentified queued work, or owner/W07 and receipt approvals are unverified.
- The remaining unmarked scheduler path cannot demonstrate a final, exact-generation veto. Keep the feature off and do not claim complete rollout.
