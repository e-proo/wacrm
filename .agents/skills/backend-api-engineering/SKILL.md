---
name: backend-api-engineering
description: Design, implement and review server-side APIs, workers, webhooks, queues, background jobs and service refactors, especially Next.js and CodeIgniter. Use for backend contracts, retries, scheduling and duplicate operations or أخطاء الخادم وتكرار العمليات.
---

# Backend and API Engineering

## Trace the contract

1. Enumerate callers including forms, public APIs, workers, scheduled tasks and older clients. Read the actual route registration, auth middleware, schema, errors and integration tests. Capture the current contract with an example before editing.
2. Specify method, authenticated actor, scope, required and optional fields, missing vs null vs zero, units, time zone, limits, response states and which errors allow retry. Keep validation at boundaries and domain rules in one existing owner. Preserve translation keys and machine-readable errors without leaking internals.
3. For incompatible changes use additive fields or versioning with a migration window. Test an older caller, an updated caller and a malformed request. Do not assume a successful HTTP response proves a business effect.

## Model mutations explicitly

Write the transition as prior state → guard → atomic write → next state → external effect → evidence. Recheck permissions and state when executing deferred work. Protect concurrent transitions using a conditional write, constraint or project lock and check the actual result. Keep external I/O outside long database transactions. For effects after commit, reuse the project's durable job or outbox if available. Demonstrate how committed work survives a crash before enqueue.

For retryable commands define the operation identity, scope, payload binding and retention window. Repeating an identical authorized operation should return its known result. A changed payload under the same identity must not silently reuse or overwrite earlier work. Reauthorize reads of previous results. A new deliberate payment or send is different from a network retry.

| Failure window | Required evidence |
|---|---|
| Before write or failed validation | No partial changes or effects |
| Two simultaneous claims | Only the current owner can advance state. Stale completion cannot overwrite newer state. |
| Committed, response lost | Reconcile using a stable operation reference before retry |
| Provider may have accepted | Preserve unknown status until authoritative reconciliation. Never promise exactly-once delivery without proof. |
| Duplicate or late callback | Dedupe by scoped event identity and enforce valid state transitions |
| Partial batch failure | Preserve successes and individually reconcile ambiguous items |

Bound timeouts, retries, backoff, queue depth and pagination according to measured needs. Do not retry policy denials. Distinguish accepted, queued, delivered, failed and unknown. Use stable ordering and bounded data access on list endpoints.

## Project fit

- WACRM: inspect the installed Next.js guide, route handlers, service and worker boundaries. Verify workspace membership, current channel, approved revision, policy, consent and blocked recipients through the authoritative path. Approval, scheduling and dispatch are distinct. Never use a UI toggle as authorization.
- POS: respect CI4 route verbs and filters, controller orchestration, model-owned queries and library-owned calculations. Check every caller and postback. Separate saving a payment from printing its voucher. Reprinting reads the saved record.

Test through the entry point with synthetic fixtures and fake transports. Assert durable state, effect counts, audit events and visible outcome, including zero effects on denial. Report compatibility and remaining failure windows.
