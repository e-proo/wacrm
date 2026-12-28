# Verification and acceptance

Choose the smallest set covering the real risk. Use synthetic, non-identifying data. Use isolated test doubles for external effects. Respect the project's QA matrix and stricter acceptance rules.

## Compare equivalent journeys

Fix the role, initial data, viewport, entry point and definition of done. Measure first-time setup separately from recurring use. Compare like with like.

| Metric | Counting rule |
|---|---|
| Meaningful steps | Stages requiring a distinct decision or commitment. Count review even on the same page. |
| Activations | Taps, clicks or equivalent key commands on a stated path. Count required navigation and recovery. Count text entries separately. |
| Manual input | Required fields entered, repeated values and avoidable decisions. |
| Visible choices | Competing actions visible at the point of highest uncertainty. Note what moved and whether people can still find it. |
| Completion | Independent correct outcomes over attempts. Record help, errors, backtracking and abandonment separately. |
| Time | From a specified start to a verified result. Record waiting separately. Use actual measurements with sample size, never estimates presented as timings. |

Mark evidence by scenario: observed, automated, derived from code, proposed or untested. Do not report fabricated baselines, savings, satisfaction or universal target counts. A click reduction is a regression if it increases mistaken commitments or makes recovery harder.

## Acceptance scenarios

Write each as given role and state, when action, then visible outcome, retained data and allowed side effects. Verify the relevant server response or mocked contract as well as the UI.

1. Newcomer and returning operator complete the common task. Confirm the final state can be found again after navigation.
2. Back, edit, dismiss, invalid field in collapsed options, long data, empty list and no matches. Focus the problem and retain unrelated work.
3. Missing permission, changed scope, expired approval or stale values. No unauthorized action or misleading success. Read-only users get an appropriate next step.
4. Slow response, repeated activation, interrupted request and partial success. Verify no duplicate effect in the test harness. Distinguish an unknown outcome from a confirmed failure. Reconcile before retry.
5. Narrow phone (for example 360 CSS px), desktop, keyboard-only and zoom. Check scrolling to the last item, focus order and return, sticky controls, virtual keyboard, accessible names, status announcements and long text. Include tablet, RTL/LTR, supported themes, reduced motion and before/after screenshots as required. Check target sizes against the design system. Prefer at least 44 × 44 CSS px for primary touch actions.
6. Check relevant regressions such as network requests per edit, layout shifts, lost filters, repeat fetches or full reloads. Use existing performance budgets.

## Human validation when available

Give a realistic goal without naming the controls. Observe the first attempted action and points where the participant stops. Ask what they expect before a consequential action and how they know it worked. Do not coach unless stuck. Record assistance. Avoid real transactions. A walkthrough can predict risks but cannot establish real completion rates.

## Compact handoff

- Actor and outcome
- Current path → revised path, including what moved or disappeared and why
- Main exception and recovery
- Before / after / evidence for comparable metrics
- Tests passed, failed and unrun with the remaining risk

Block a readiness claim for unauthorized effects, data loss, wrong recipients or amounts, duplicate execution, false success, or an unreachable essential action. For lower severity issues name the affected task, consequence, priority and next check. Preserve observed limitations even when the underlying code tests pass.
