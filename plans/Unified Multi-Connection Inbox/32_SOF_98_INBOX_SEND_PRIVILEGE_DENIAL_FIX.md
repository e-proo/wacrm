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

## 6. Verification state and authorization boundary

- Unit tests: focused suites green (42 tests). Full local suite: 2719 passed, 21 skipped,
  one failure in `src/lib/ai/tasks/orchestrator.test.ts` that is a Windows `core.autocrlf`
  artifact (the test compares source text against `\n`); the Linux CI run is authoritative.
- TEST, read-only (no provider call, no reservation, no row written): the preflight
  resolved membership `19e55420-ed48-4920-8cb8-071d3dec090c`, policy
  `blocked_reason=null` and recipient `55950840987649@lid`, and the final policy fence
  passed. The prior ingress-provenance row belongs to an expired membership
  (`5d6bb8b9-...`), so the current-session proof RPC is the active path.
- Live message acceptance: not performed in this step; it requires one authorized send
  from the Inbox followed by provider ACK, `messages` row and `provider_message_id`
  verification. Production readiness is not claimed.

## 7. CI verification (2026-12-05)

Both commits were pushed to `refactor/service-platform-v2`; head
`61e5740941e76efe1694ef5128e1ab3b95f7fc55`.

| Run | Result |
| --- | --- |
| [CI 47458343944](https://github.com/e-proo/wacrm/actions/runs/47458343944) (`Lint, typecheck, test, build`) | SUCCESS — 335 test files passed, 16 skipped |
| [Migrations 47458344109](https://github.com/e-proo/wacrm/actions/runs/47458344109) (`Apply to a clean database`) | SUCCESS — no schema change, replay of the existing ledger |
| [PR CI 47458337917](https://github.com/e-proo/wacrm/actions/runs/47458337917) | SUCCESS |

Implementation complete and CI verified. TEST permissions and the pre-dispatch chain are
verified read-only; live message acceptance remains outstanding.
