# Coverage V2 bounded local batch — CV-01 and partial CV-02

**PASS for the isolated no-send scope** ([CI job](https://github.com/e-proo/wacrm/actions/runs/49459534178/job/152252867942), 2026-12-15 04:02 UTC, application `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c), [pinned fixture](https://github.com/e-proo/wacrm/blob/0da78c872d3d70864b6584516d53bcdb6339af48/plans/sof-18/coverage-batch-local.test.ts)). Used the candidate server-only read overlay previously described in the SCH-6 checkpoint. No Deployment or hosted change.

- Actual Coverage V2 Task creator accepted two synthetic CRM contacts with no matching supplier history, persisted their order and the reviewed route/revision, and returned the same durable Task on replay. Supplier history advice did not widen any delivery permissions.
- Rejected duplicated selection, the requester as supplier, missing contact, and cross-account contact before creating an extra Task.
- Attempting to switch the active queued Task silently from the synthetic Meta route to a synthetic OpenWA route was refused; the original Task/ordered recipients were preserved. This does not prove the entire pending edit through reviewed approval route.
- Zero targets, model runs, outbound rows and messages. Only isolated local REST access. Teardown succeeded. No delivery workers, outbound attempt, provider credentials, hosted database, or network transport was used.

The first attempt had a disposable-runner port collision with another QA workflow. A second fixture incorrectly tried two Meta connections in one account. Serial CI and a valid synthetic alternate provider corrected fixtures without changing the app or weakening database constraints.

**Do not claim:** real bounded batch acceptance, per-recipient opt-out/limits enforcement at actual dispatch, multi-supplier decline/partial quote correlation, human takeover, ambiguity handling in an operator run, live rollback or ordinary inbound. These remain as specified in [the acceptance matrix](https://github.com/e-proo/wacrm/blob/cf7929aad51c37c1b08232f14400cb5035a9269f/plans/sof-18/COVERAGE_V2_NO_SEND_ACCEPTANCE_MATRIX.md). Keep SOF-23/24/66 open; do not rerun CV-01/partial CV-02 unless their inputs/contract/compiled application change.
