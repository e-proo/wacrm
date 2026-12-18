# WACRM — Linear Governance & Delivery Policies

Last reconciled: 2026-12-09  
Repository: `e-proo/wacrm`  
Authorized engineering branch: `refactor/service-platform-v2`

## 1. Systems of record

| Concern | Source of truth |
|---|---|
| Code, architecture, migrations, tests, CI and technical plans | GitHub repository and exact commit SHA |
| Work ownership, scope, priority, dependencies, decisions and acceptance state | Linear |
| Hosted development acceptance | Supabase TEST, after confirming the exact project |
| Provider behavior | Meta/OpenWA adapters and provider evidence recorded in Linear |
| Production readiness and release decision | Independent documented approval; never inferred from CI or TEST |

## 2. Priority policy

- **Urgent (1):** Active blocker, security/policy risk, critical delivery gate, or work blocking multiple active streams. Must have a clear reason and immediate next action.
- **High (2):** Important work on the current delivery path or prerequisite for an upcoming milestone.
- **Medium (3):** Planned follow-up, non-blocking quality improvement, or work with a deferred gate.
- **Low (4):** Optional backlog and cleanup without a near-term dependency.
- **No priority (0):** Imported/administrative items or work not yet triaged. Never use as a substitute for Medium.

Priority is not workflow status. Reassess it when blockers or delivery sequence change; do not make every issue Urgent.

## 3. Workflow status policy

| Status | Meaning |
|---|---|
| Backlog | Valid work, intentionally not scheduled |
| Todo | Ready to start; dependencies and acceptance are clear |
| In Progress | Active implementation, investigation or verification |
| In Review | Implementation submitted for review; acceptance is not implied |
| Done | Issue-specific Definition of Done and required evidence are satisfied |
| Duplicate / Canceled | Only for verified duplicate or explicitly canceled scope |

Parent issues must reflect active child execution. Do not mark a parent Done while required children or acceptance gates remain open. Green PR/CI alone never closes an issue.

## 4. Label taxonomy

Use existing generic labels (`Bug`, `Feature`, `Improvement`) for work type only. Team-scoped labels classify domain and gates:

- `OPS-SIMPLE`: unified operations workstream.
- `Area: Security & Policy`: tenant isolation, consent, authorization, RLS/grants and policy contracts.
- `Area: Worker`: worker ownership, readiness, scheduler and recovery.
- `Area: UX`: user journeys, visual system, accessibility, localization and responsive behavior.
- `Area: Integration`: Task/CRM/Inbox/provider integration.
- `Area: Performance`: measured performance and reliability.
- `Gate: TEST`: hosted TEST evidence required; local tests and CI are insufficient.
- `Gate: Live`: separately authorized, bounded live acceptance required.
- `Gate: Production`: independent Production release/GO-NO-GO approval required; this is a tracking label, never permission.
- `Safety: No Live Send`: no real WhatsApp send under the current issue scope.

Labels are classification, not permission grants. Do not create synonyms, delete/retire labels, or infer authorization from a label.

## 5. Evidence and completion levels

Record each level independently:
1. Implementation present.
2. Local tests passed (identify machine/branch/SHA and commands).
3. GitHub CI passed (exact SHA and run URLs).
4. Hosted TEST verified (exact project, migration IDs, SQL/RLS/grants and no-send evidence).
5. Live acceptance completed (explicit authorization, bounded owned cohort, provider outcomes and reconciliation).
6. Production ready (independent security, operations, product/legal and release approvals).

Never promote an issue to Done using evidence from a lower level when its Definition of Done requires a higher level. Record owner-reported evidence as owner-reported; do not describe it as independently reproduced.

## 6. Dependency policy

- Use `blockedBy` / `blocks` only for true prerequisites; use `relatedTo` for coordination without hard ordering.
- Do not add duplicate relations or use parent-child structure as a substitute for blockers.
- Keep Agent Task, Inbox and WhatsApp/OpenWA project gates separate. They coordinate under WACRM without sharing completion status.
- A blocked child remains visible in its own project and keeps its actual state.

## 7. Safety and release policy

- WACRM owns tenant identity, authorization, consent, business state, idempotency, audit and outcomes.
- Meta Cloud remains the official/default production transport; OpenWA is optional and bounded.
- No implicit activation, auto-failover, blind resend, or ambiguous-timeout retry.
- No live WhatsApp sends, worker activation, Production DB/configuration/deployment, credential rotation, destructive changes, or broad permission changes without separate explicit authorization.
- Preserve applied migrations; use additive migrations. Never weaken RLS/grants/tenant isolation to satisfy tests.
- NOTE-001, NOTE-019, NOTE-020 and NOTE-021 remain independent governance/risk items.

## 8. OPS-SIMPLE delivery map

| Milestone | Issues | Exit principle |
|---|---|---|
| M0 — Audit & Foundations | SOF-102–SOF-105 | Reviewed audit/contracts, policy and worker/UX foundations |
| M1 — Operations UX & Integration | SOF-106–SOF-108 | Operations center, task flow and canonical Task/Inbox integration |
| M2 — Performance & Acceptance | SOF-109–SOF-110 | Measured performance, integrated regression and gated acceptance |

Parent SOF-101 is In Progress. SOF-102–SOF-105 are In Progress. SOF-106–SOF-110 remain Todo pending their prerequisites.

OPS-SIMPLE milestones: M0 Audit & Foundations (SOF-102–105), M1 Operations UX & Integration (SOF-106–108), and M2 Performance & Acceptance (SOF-109–110).

## 9. Current evidence snapshot — 2026-12-09

- Owner-reported Local UI QA: 11/11 passed; details in [Linear QA evidence](https://linear.app/eproo/document/wacrm-local-ui-qa-results-2026-12-09-3d0cd688c898). This does not close Inbox SOF-90, hosted TEST, live or Production gates.
- GitHub branch HEAD observed: `06211e01bfea3e66cf52f3e71bc4f6e42fe81ecd`. Push CI 48191694546, PR CI 48191704495 and clean migration replay 48191704436 succeeded on that exact source HEAD.
- PR #9 exact-head CI 48204167566 and Migrations 48204167578 succeeded; PR #10 CI 48195077214 succeeded; PR #11 CI 48195527289 succeeded.
- Combined rehearsal PR #12 CI 48204384887 and Migrations 48204384888 succeeded. PR #12 is Draft / DO NOT MERGE.
- Owner-reported local typecheck, lint and build passed; lint had 91 warnings. Local `npm test` output was not supplied in this checkpoint.
- No live send, worker activation, Production deployment or Production database/configuration change is authorized by this snapshot.

## 10. Initiative and view availability

The current Linear connector returned `tool not found` for initiative list/create operations, and no custom views were found. Do not create duplicate initiatives or assume an initiative is absent solely from a failed connector call. The three existing WACRM projects remain separate until initiative support can be verified.
