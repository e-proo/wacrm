# SOF-98 — Scoped Inbox send `pre_dispatch_denied` privilege fix

**Date:** 2026-12-05
**Repository:** `e-proo/wacrm`
**Branch:** `refactor/service-platform-v2`
**TEST project:** `pqirsnfupofhulmewakq`
**Baseline commit:** `6d9f8bc334b1066cfacbf1b5d586363a3e9758d1`

## 1. Symptom

Every scoped Inbox send on thread `ddef3ba0-2a68-41a9-a771-a43e66abead3` returned
`state=blocked` with `code=pre_dispatch_denied`. `inbox_action_intents` recorded nine
blocked attempts between 2026-12-03 and 2026-12-05, all with `dispatch_started_at=null`,
no new `messages` row and no `whatsapp_guardrail_events` reservation, so no provider
request was ever attempted.

## 2. Evidence

`postgres_logs` for the attempt window (UTC):

| Timestamp | Error | Resolution |
| --- | --- | --- |
| 2026-12-05 00:20:33 | `permission denied for table whatsapp_channels`, `... whatsapp_channel_memberships` | fixed by `6d9f8bc3` (privileged client for channel/membership metadata) |
| 2026-12-05 00:36:37 | `permission denied for table inbox_message_memberships` | fixed here |

`has_table_privilege('authenticated', oid, 'SELECT')` is `false` for all three tables;
`service_role` retains `SELECT`. Reproduced in SQL with `set local role authenticated`
against `public.inbox_message_memberships` (`42501 permission denied`).

## 3. Root cause

`resolveScopedRecipient` (`src/lib/whatsapp/transport/openwa/recipient.ts`) resolved the
current-ingress provenance row through the caller-scoped client. PostgREST fails a
service-role-only table with `permission denied` instead of returning no rows, so the
resolver threw `retryable_provider_failure` before the proof RPC, the reservation or any
provider call. The route's `catch` block discarded the error, which is why every local
failure surfaced as the same generic `pre_dispatch_denied`.

## 4. Fix

- The provenance read now uses the privileged client (`privilegedDb`) with the exact
  `message_id`, `account_id`, `conversation_id`, `thread_id`, `channel_id`,
  `connection_id`, `membership_id`, `provider` and `evidence_kind` filters.
- Conversations, contacts, connections and message history stay on the RLS-scoped client.
  No grant was widened, no RLS policy was relaxed and no migration was added.
- `performScopedAction` no longer swallows the caught error: it logs the intent, action,
  recorded state, classified reason and a truncated detail, and returns the additive
  `reason` field on a blocked outcome. The action pane shows it next to the public code
  and keeps it in the per-thread session attempt.

## 5. Regression coverage

- `recipient.test.ts`: provenance reads must use the privileged client and keep every
  tenant/route filter; the caller client never touches a service-role-only table.
- `inbox-send-privilege.source.test.ts`: source guard that fails if any service-role-only
  table in the scoped send path is read without the privileged client.
- `scoped-action-route.test.ts`: a blocked outcome reports a stable public code plus the
  concrete reason and never dispatches twice.
- `inbox-send-preflight.live.test.ts` (opt-in, `WACRM_INBOX_PREFLIGHT_LIVE=1`): runs the
  real pre-dispatch chain on TEST, stops before the reservation, and asserts the tables
  still reject non-service-role reads.
- `status-lifecycle.test.ts`: regression for the live OpenWA provider ID
  `true_55950840987649@lid_3EB06F46699E9DEBAC8CF1`; it proves that a mismatching webhook
  event ID is not used as the message identity.

## 6. Verification state and authorization boundary

- Unit tests: focused suites green (42 tests). Full local suite: 2719 passed, 21 skipped,
  one failure in `src/lib/ai/tasks/orchestrator.test.ts` that is a Windows `core.autocrlf`
  artifact (the test compares source text against `\n`); the Linux CI run is authoritative.
- TEST, read-only (no provider call, no reservation, no row written): the preflight
  resolved membership `19e55420-ed48-4920-8cb8-071d3dec090c`, policy
  `blocked_reason=null` and recipient `55950840987649@lid`, and the final policy fence
  passed. The prior ingress-provenance row belongs to an expired membership
  (`5d6bb8b9-...`), so the current-session proof RPC is the active path.
- Live send on TEST (2026-12-05, user-authorized, one message): confirmed in the database
  without a second send. Intent `c2a6fba2-c5e0-4014-8f0e-0ce93ff81af6` is
  `accepted`, has `dispatch_started_at=2026-12-05 01:18:15.693747+00` and points to
  message `b3e4fa49-c9e2-4ee6-9e37-248af38e21d3`. The message is `status=sent`,
  `provider=openwa`, and has `provider_message_id=`
  `true_55950840987649@lid_3EB06F46699E9DEBAC8CF1`.
- Persistence and duplicate checks: exactly one `messages` row matches that provider
  identifier; one canonical outbound row (`98c0dc3a-f9ea-4258-876f-158c65b05b45`)
  links it through `source_message_id` and the same native/provider identifier.
  The guardrail audit shows the expected `reserved` then `success` decisions at
  01:18:11 and 01:18:18 UTC. No independent OpenWA ACK disposition was recorded for
  this message; the available ACK audit and webhook rows are older or unrelated.
- Acceptance boundary: implementation complete, TEST verified, and CI verified. The
  live provider send is database-confirmed and the user reported delivery, but
  independent Provider ACK evidence is still outstanding. `Production ready` is not
  claimed.
- Follow-up execution status: local `node`/`npm` remained unavailable, so verification
  was run on GitHub after the authorized push of commit
  `f8a68e1378fe456da450904f2cf497ce8d8cfebc`. No migration, permission change or
  additional send was performed.

## 7. CI verification (2026-12-05)

The authorized ACK regression/report commit was pushed to `refactor/service-platform-v2`;
head `f8a68e1378fe456da450904f2cf497ce8d8cfebc`.

| Run | Result |
| --- | --- |
| [CI 47458343944](https://github.com/e-proo/wacrm/actions/runs/47458343944) (`Lint, typecheck, test, build`) | SUCCESS — 335 test files passed, 16 skipped |
| [Migrations 47458344109](https://github.com/e-proo/wacrm/actions/runs/47458344109) (`Apply to a clean database`) | SUCCESS — no schema change, replay of the existing ledger |
| [PR CI 47458337917](https://github.com/e-proo/wacrm/actions/runs/47458337917) | SUCCESS |
| [Push CI 47462263836](https://github.com/e-proo/wacrm/actions/runs/47462263836) (`Lint, typecheck, test, build`) | SUCCESS — lint, typecheck, security gates, tests and build passed |
| [PR CI 47462273146](https://github.com/e-proo/wacrm/actions/runs/47462273146) (`Lint, typecheck, test, build`) | SUCCESS — lint, typecheck, security gates, tests and build passed |
| [Migrations 47462273130](https://github.com/e-proo/wacrm/actions/runs/47462273130) (`Apply to a clean database`) | SUCCESS — no schema change |

Implementation complete, TEST verified, and CI verified on commit `f8a68e13`. The live
send and persistence path are confirmed on TEST; independent Provider ACK/reconciliation
evidence remains outstanding, so live acceptance is not fully proven and Production
readiness is not claimed.
