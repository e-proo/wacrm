<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Knowledge base (معرفة المشروع)

This repository ships an internal knowledge base under `plans/`. It is the source of truth for architecture, data contracts, and phased implementation scope. Before working on a matching feature, READ the relevant documents first — do not rely on memory or training data for these topics.

## Multi-provider AI (تعدد مزودي الخدمة)
Start here: `plans/تعدد مزودي الخدمة/WACRM_AI_MultiProvider_Documentation_v1.0/README.md`
- `architecture/TARGET_ARCHITECTURE.md` — provider abstraction, routing, data/API contracts
- `architecture/PROVIDER_COMPATIBILITY_MATRIX.md` + `architecture/DECISIONS.md` (ADRs)
- `prompts/PHASE_00_*.md` … `PHASE_06_*.md` — one implementation prompt per phase; follow them in order
- `delivery/IMPLEMENTATION_ROADMAP.md`, `delivery/TEST_AND_ACCEPTANCE_MATRIX.md`, `delivery/SECURITY_AND_OPERATIONS.md`

## Multi-agent & services department (تعدد الوكلاء وقسم الخدمات)
Start here: `plans/تعدد الوكلاء وقسم الخدمات/00_START_HERE.md`
- `01_TARGET_ARCHITECTURE_AND_MIGRATION.md` … `07_TESTING_SECURITY_RELEASE_RUNBOOK.md` — sequential phases

## Database / backend contracts
- `supabase/migrations/*.sql` — numbered migration history; new schema changes go in a new numbered migration file, never edit old ones.

Rules:
- When a task matches a phase, read that phase document fully and implement exactly its scope.
- Treat these docs as authoritative; if code and docs conflict, surface the conflict instead of silently diverging.
- Do not edit or delete knowledge-base documents unless explicitly asked.

## Product UX for user-facing workflows

For user-facing features, redesigns and usability reviews, apply [Product UX Architect](.agents/skills/product-ux-architect/SKILL.md) to the affected journey. For operations, consult the matching sections of [OPS-SIMPLE](plans/OPS_SIMPLE_UNIFIED_OPERATIONS_UX_PERFORMANCE.md). Keep required policy checks, consent, permissions and explicit confirmation intact. Verify the ordinary path and a meaningful exception on mobile and desktop, and report untested states. A design review never authorizes live sends or rollout.

## Engineering decisions and verification

For nontrivial changes use [Principal Software Engineer](.agents/skills/principal-software-engineer/SKILL.md) to trace affected callers and invariants, then select relevant backend, database, application security and reliability guidance. Use [Product UX Architect](.agents/skills/product-ux-architect/SKILL.md) for visible behavior. Keep this file and applicable project rules authoritative. No personal plugin installation is required.

For deferred operations verify tenant scope, approval revision and recipient eligibility at execution. Check duplicate work and uncertain delivery using mock transports. For migrations preserve the historical chain and follow [migration replay rules](supabase/migrations/README.md). No live sends or hosted database changes are authorized by this review.

Apply [Engineering Quality Gate](.agents/skills/engineering-quality-gate/SKILL.md) to the final diff. Record the revision, checks, failures and untested risks. The Engineering checks workflow validates structure and lists review areas on development pushes and pull requests. It does not replace the project test suites or authorize a release. To reproduce locally, run from the repository root with a full base commit in BASE_SHA.

```bash
python3 -B .agents/skills/engineering-quality-gate/scripts/test_gate.py
python3 -B .agents/skills/engineering-quality-gate/scripts/gate.py --project wacrm --base "$BASE_SHA"
```
