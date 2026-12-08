# OPS-SIMPLE — Unified Operations, Simple UX & Performance

Status: planned / not implemented. Owner requested preparation on GitHub and Linear, not runtime activation.
Branch: `refactor/service-platform-v2`.
Planning baseline: `4620b4e1636f9a814013a8fa0c6df6f82a7535de`.
Linear parent: [SOF-101](https://linear.app/eproo/issue/SOF-101), existing AI Agent Task & Outreach Platform V1; cross-project dependencies with OpenWA and Unified Multi-Connection Inbox.

## 1. Product goal

Connect WhatsApp once, configure an authorized agent and default session, choose targets, preview readiness, start/schedule, then track results in Tasks and Inbox. Make routine operations simple; keep advanced controls discoverable for authorized administrators. Display actual readiness and actionable blockers, not merely switches. A user should not have to enable Pilot or navigate several settings screens for each ordinary authorized task once the normal-mode policy has been approved and implemented.

## 2. Verified starting point and constraints

- The planning review on the branch above confirmed `scripts/dev-with-agent-tasks.mjs` and `scripts/dev-agent-task-config.mjs` already support bounded automatic workers on pinned TEST, with opt-out. Process health and account execution authorization are separate.
- Prior direct read-only TEST inspection confirmed `public.openwa_agent_phone_call_authorized` requires `g.pilot_enabled IS TRUE` and an active scoped phone-call Pilot grant. Callers: `claim_agent_task_outbound_message`, `claim_bound_agent_task_outbound_message`, `reserve_agent_task_outbound_message`, `reserve_bound_agent_task_outbound_message`. Reinspect at implementation HEAD.
- SOF-66 remains In Progress; preserve previous operator-attested evidence and do not repeat live messages just to fill documentation gaps. Existing TEST-only consent policy is intentional until a revised bounded TEST policy is reviewed. Do not simply remove the Pilot check.
- Existing Inbox recipient verification and canonical routes (SOF-92/95/98/100) must be reused; no parallel identity or conversation store.
- NOTE-001 security, NOTE-019 external monitoring, NOTE-020 external runtime and NOTE-021 multi-connection agent readiness remain separate. No automatic expansion of scope or claim of production readiness.

## 3. Architecture and operating model

WACRM owns tenant/account identity, CRM, authorization, consent, execution, durable state and audit. Meta Cloud remains the official/default production provider. OpenWA remains an optional bounded transport. Reuse existing server services, SQL reservations, worker scheduler, adapters, UI primitives and theme. No new queue, duplicate business rules, UI framework, monitoring stack or external runtime by default.

Separate:
- Environment (local/TEST/staging/Production, verified independently).
- Execution policy (authorized/paused/disabled; cutover and feature gates remain explicit).
- Worker health (observed heartbeat, freshness, owner/leases; unknown is not ready).
- Session readiness and guardrails (provider, authorized route, circuit, stop, limits).
- Consent (evidence, purpose, account/connection/recipient/workload, expiry and revocation).
- Pilot (bounded test cohort and caps; not a substitute for consent).

Use a common server-side policy contract with stable reason codes and localized descriptions. Preflight is advisory; revalidate authorization and identity at reservation, claim and dispatch. Preserve Meta template and 24h rules, tenant isolation, audit, opt-out, no duplicate sends, cooldowns/budgets, and safe reconciliation after ambiguous provider outcomes. No implicit activation, automatic route fallback, or broad permission changes.

## 4. UX and visual design requirements

- Arabic-first RTL, existing locales/LTR, light/dark theme, desktop/tablet/mobile. Existing design tokens and reusable primitives; no hard-coded competing palette. Consistent typography, spacing, icons, status and controls; accessible contrast, keyboard focus and reduced motion (WCAG 2.2 AA target for touched flows).
- One primary action per screen. Progressive disclosure of advanced technical options. Clear hierarchy; no decorative cards, animations or duplicate menus without a user benefit.
- Operations center: actual environment, readiness summary, last observation, session/agent/task/scheduler/automation/campaign status and a relevant next action. Read-only users cannot mutate. Show stale/unknown/partial states, not fictitious green indicators.
- Task form: existing authorized agent/type, default eligible connection with explicit override before execution, searchable CRM contacts or international phones, now/schedule, target eligibility and explicit start/schedule confirmation. Record consent only from genuine authorized evidence, never prechecked. Preserve drafts and show actionable per-target errors. Common valid flow goal: no more than four meaningful steps after choosing task type; do not remove safety checks to hit a metric.
- Task tracking and Inbox: consistent per-target delivery, reply, human takeover, pause/resume/cancel and honest terminal outcomes. Freeze route/revision after start. Distinguish queued, accepted, delivered, failed and unknown; never imply delivery from request acceptance.
- Visual acceptance: before/after screenshots on representative desktop and mobile, RTL/LTR and light/dark, keyboard and loading/empty/error states. Review design before widening rollout.

## 5. Performance and code quality

Measure before optimizing. Establish reproducible cold/warm baseline with representative data, device/network, exact SHA and repeatable commands. Proposed user-facing budgets: p75 LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1; these are targets, not measured outcomes. Record API p50/p95, query count/plans, payload/bundle size, worker lag/throughput, CPU/memory. Set evidence-based budgets during audit and compare final HEAD, document justified exceptions.

Profile real bottlenecks; scoped projections, cursor pagination, query/index review, deduplicated requests, stale fetch cancellation, tenant-safe caching/invalidation, bounded realtime subscriptions, lazy-load expensive UI, minimize client JS. Bound worker concurrency, timeouts, leases, retries, backpressure and recovery. No weakening authorization, consent, limits or provider cadence for speed. No blanket rewrite: trace callers before removing legacy code, prefer typed existing contracts, additive migrations and small reviewable diffs.

## 6. Linear execution map

| Phase | Issue | Delivery | Depends on |
| --- | --- | --- | --- |
| 00 | [SOF-102](https://linear.app/eproo/issue/SOF-102) | Audit, ADR, ownership, baseline and explicit policy decision | Existing source evidence |
| 01 | [SOF-103](https://linear.app/eproo/issue/SOF-103) | Consent/Pilot/outbound authorization, SQL and dispatch parity | 102 |
| 02 | [SOF-104](https://linear.app/eproo/issue/SOF-104) | Worker readiness, execution control and safe recovery | 102 |
| 03 | [SOF-105](https://linear.app/eproo/issue/SOF-105) | Shared visual system and accessibility | 102 |
| 04 | [SOF-106](https://linear.app/eproo/issue/SOF-106) | Operations center with real status | 104, 105 |
| 05 | [SOF-107](https://linear.app/eproo/issue/SOF-107) | Simplified task form and preflight | 103, 104, 105 |
| 06 | [SOF-108](https://linear.app/eproo/issue/SOF-108) | Multi-session canonical Task/Inbox integration | 102, 103; relevant SOF-95/100 acceptance before live route enablement |
| 07 | [SOF-109](https://linear.app/eproo/issue/SOF-109) | Measured performance, reliability, incremental cleanup | 102; rebenchmark final integrated HEAD |
| 08 | [SOF-110](https://linear.app/eproo/issue/SOF-110) | Regression, TEST acceptance and controlled rollout | 103–109 |

Phases 01/02/03/07 may proceed independently after approved contracts, with coordinated shared interfaces. Do not change existing issue status or replace established acceptance gates.

## 7. Acceptance and rollout

- No-send SQL/API/unit/integration tests: Pilot on/off in authorized bounded TEST mode, valid/missing/expired/revoked consent, fresh/old/new recipients and multiple targets, wrong account/session, ambiguous LID, paused/disconnected session, rate/budget/circuit, Meta templates, role/tenant checks. Recheck final dispatch and concurrent claims, idempotency and unknown-send reconciliation.
- Verify runtime-off/account-off/Pilot-off independently; stale heartbeat, one execution owner, restart, drain, pause/resume/cancel. Inbound and safe reconciliation continue as appropriate during stop; no new sends.
- Verify CRM/Inbox correct identity, thread, provider, session and reply correlation including concurrent/same-number sessions, human takeover and opt-out. No silent cross-session fallback or duplicate.
- UI flow and visual acceptance as section 4; compare performance as section 5.
- Exact HEAD lint/typecheck/unit/build and relevant CI workflows actual success; additive migration clean replay, hosted TEST verification with IDs, RLS/grants/advisors, rollback and drain proof. No weakening protections for tests.
- Live TEST requires separate explicit authorization, verified owned/consented bounded cohort and worker ownership; reuse existing evidence where behavior unchanged. Record provider outcomes, no blind resend and rollback to prior safe state. Production changes and normal-policy expansion outside approved TEST require independent explicit authorization and applicable release gates.
- Separate implementation complete, local tested, CI verified, TEST verified, live acceptance and production readiness. Do not close parent until applicable evidence is recorded, and note remaining debt/risks.

## 8. Planning-only limitations

This file and Linear issues are planning artifacts. No local Windows working-tree inspection, implementation, migrations, runtime configuration, worker activation, live sends, new benchmark, or acceptance tests performed by this planning update. Existing source evidence must be rechecked during phase 00.
