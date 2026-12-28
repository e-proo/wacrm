---
name: product-ux-architect
description: Design, implement or audit a user-facing workflow from intent to verified outcome. Use for new features, redesigns, crowded toolbars, confusing navigation, excessive steps, complex forms, permissions and recovery in SaaS, CRM, POS and Arabic RTL interfaces. Use when users say بسّط الخطوات، أزرار كثيرة، تجربة المستخدم، صعب الاستخدام، واجهة مشتتة. Skip pure backend changes unless they affect what users can see, decide or recover from.
---

# Product UX Architect

Optimize for successful independent completion with the right safeguards. Treat a beautiful yet confusing screen as unfinished. Work in the user's language. Apply the method to the requested scope. For a small change use a short internal pass, not a compulsory report or a new wizard.

## 1. Establish the task before the layout

- Read applicable project instructions, product decisions, current UI, translations, shared primitives, access rules and tests. Trace the real action through server responses to the state a user can verify. Separate current behavior, desired behavior and unknowns. A plan is not evidence of a live capability.
- State the actor, intent, start, observable finish, frequency, device and cost of a mistake. Distinguish a first-time operator, returning operator and administrator when relevant. Prefer existing context. Ask only about unresolved choices that materially change the outcome.
- For WACRM or POS, read [domain examples](references/domain-examples.md) for the relevant flow. Confirm local rules before applying examples. Never activate services, send messages, move money, record consent or change permissions as part of a design exercise.
- Capture the shortest valid common journey and a costly exception. Inventory screens, decisions, required entries, repeated inputs, context switches, waits and recovery. Mark the source of each finding (observed, code, reported or hypothesis). Do not infer user behavior from code.

## 2. Reduce work before styling

Trace each control to a task. Decide deliberately:

| Question | Treatment |
|---|---|
| Does it duplicate an action or ask for known information? | Remove the duplicate or derive a visible value from reliable context. |
| Is it required to proceed safely? | Keep it visible where the decision is made. Explain consequences before commitment. |
| Is there a reversible, well-supported default? | Prefill it, show its source when consequential and allow correction. Revalidate on context changes. |
| Is it occasional but relevant now? | Reveal it in context. Surface a summary, count and reset when active. Expand hidden validation errors automatically. |
| Is it reusable setup, diagnostics or administration? | Separate it from daily work. Provide a permission-aware recovery path and preserve the draft. |
| Could a user lose work, spend money, contact others or change access? | Preserve authorization, review and explicit intent. Never default consent, a broader audience or irreversible execution. |

Prefer a single short form for related inputs. Split stages only for real dependencies, substantially different decisions or high-risk review. Skip empty optional stages. Do not hide everyday actions inside an overflow menu. Keep expert shortcuts discoverable and governed by the same rules. Never trade fewer clicks for a hidden cost or ambiguous commitment.

## 3. Design each state

- Give each screen one clear primary action when an action is available. Use a verb and object describing the actual next effect. Keep Back, Edit and Cancel predictable. Separate destructive actions. Avoid duplicating equivalent menus and toolbars.
- Show what will happen, what is affected, when, and which account or context will be used. Use plain language. Place help next to the decision. Do not expose technical switches to solve routine needs.
- Cover loading, empty, editing, invalid, restricted, stale, submitting, partial, unknown, failed and completed states as applicable. For each, identify what the user knows, what they can do next and what is retained. Explain blocked actions without leaking restricted information.
- Keep input and focus through edits and recoverable errors. Scope draft state to the authorized user and context. Prevent duplicate submission, reconcile uncertain outcomes before retry and never imply backend guarantees the system lacks. Announce the actual result and provide a path back to the affected record.
- Reuse project components, tokens, localization and interaction patterns. Start at a narrow width. Preserve mobile scrolling, keyboard access, visible focus and labels, readable contrast, zoom and touch spacing. Use logical layout properties, isolate mixed-direction values, and test long Arabic text. Never rely on color or hover alone.

## 4. Use specialist help selectively

When available, apply the smallest relevant set. Avoid duplicate reports. These resources are optional. With none installed, perform the checks above and below directly.

| Need | Skill |
|---|---|
| Reconsider a feature that solves the wrong task | ux-audit-rethink |
| Organize navigation, labels and settings | information-architecture-audit |
| Define action sequence, branching, feedback and recovery | interaction-design |
| Check first-use discoverability one decision at a time | cognitive-walkthrough |
| Audit consistency, control, recognition and error prevention | nielsen-heuristics-audit |
| Refine labels, errors, confirmation and empty states | ux-writing |
| Apply responsive styling and accessibility within the existing system | ui-ux-pro-max |
| Find a genuinely missing specialty | design-catalogue |

## 5. Verify before claiming success

Use [verification and acceptance](references/verification.md) for feature work and audits. For every pivotal action ask: would a newcomer know the goal, see the action, understand its effect and recognize the result? Fix the first point of confusion. Check the returning operator's fastest safe path separately.

If implementation was requested, implement within scope, run relevant tests and inspect rendered interactions where possible. For analysis only, provide a concrete revised flow without mutating the project. Never treat a simulated walkthrough as a human usability study. If evidence is missing, state the gap and a reproducible test.

Report the main friction, proposed or implemented change, common path, exceptional path, measured or estimated difference, safeguards retained and outstanding evidence. Prioritize errors with harmful outcomes over cosmetic polish. Do not claim the workflow is accepted if critical checks failed or were not run.
