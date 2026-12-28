# Selecting evidence by risk

Use current project instructions, scripts and workflow filters. Match the operating system and database engine when they affect the result. Confirm target isolation before running any database suite. A command below is a candidate, not evidence that it ran.

## WACRM

- Check package.json and .github/workflows/ci.yml. Current core commands are npm run lint, npm run typecheck, npm test and npm run build. Include the dedicated Node tests in CI. Use CI dummy values only in the isolated runner.
- For broadcast delivery start with npm test -- src/lib/whatsapp/broadcast-worker.test.ts src/lib/whatsapp/broadcast-delivery.test.ts and the relevant review route tests. Assert no dispatch after approval revocation, no cross-workspace access, no automatic duplicate after uncertain acceptance, and correct partial outcomes. Check other affected send paths independently.
- Read supabase/migrations/README.md before schema work. Preserve the pinned mixed-version chain. New files follow the unique 14-digit timestamp and lowercase slug policy. Run bash supabase/ci/check-migration-filenames.sh and inspect .github/workflows/migrations.yml for disposable replay and upgrade checks. Verify data equivalence, role grants and isolation. Never promote temporary candidate slots into historical files.
- Use mocked or local-only integration checks. Do not run scripts marked live or enable a rollout as part of CI interpretation.

## POS

- Read AGENTS.md and the existing CI impact planner. Use python3 tools/acceptance/pos-ci-impact.py --base <base-sha> --head <head-sha> for additional guidance. Respect its full fallback and release rules. Do not bypass existing workflows or infer that skipped suites passed.
- Follow the PHP dry-run formatter and existing per-class PHPUnit conventions. Use composer test only against a verified disposable test database. For collections start with vendor/bin/phpunit tests/Models/CustomerCollectionTest.php. Check relevant MySQL and MariaDB behavior. For languages use vendor/bin/phpunit tests/LanguageFilesTest.php. For source asset changes verify npm run build as applicable.
- For collections verify one posting per operation, allocations, remaining balance, cash shift or non-cash ledger and reversal. Force model failure before commit and printer failure after it. Verify role, scope and token checks. For returns reconcile payment, debt reduction, tax, discount and stock. Distinguish quotes from completed sales.
- For installer or updater changes require isolated Windows evidence, offline behavior, version compatibility, backup restore and rollback. Never use a customer's live installation for acceptance. A successful package build is not a field test.

## Common review

For a visible workflow apply product-ux-architect. Record phone and desktop evidence, first-use and recovery, keyboard, RTL and applicable locales. Run tool self-tests with python3 .agents/skills/engineering-quality-gate/scripts/test_gate.py when the scope check changes. The script takes full commit IDs only. Missing Git history is an error. A zero exit covers the structural checks printed by that run only.
