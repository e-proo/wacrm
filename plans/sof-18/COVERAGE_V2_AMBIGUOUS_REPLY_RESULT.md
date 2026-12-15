# Coverage V2 — ambiguous reply with two active tasks (CV-04 partial)

**PASS in no-transport, disposable CI.** Application `c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c`, [exact fixture](https://github.com/e-proo/wacrm/blob/985e634ca97d6ab43c83ad995cbdaa5376bf9f2f/plans/sof-18/coverage-ambiguity-local.test.ts), [completed job](https://github.com/e-proo/wacrm/actions/runs/49470905497/job/152290721927), 2026-12-15 05:27 UTC. The independently audited narrower 47-column service read candidate was used for this application scenario, only on disposable CI.

- Two actual Coverage V2 tasks for different requests shared one synthetic supplier conversation, with one awaiting-reply target each. The fixture added two fabricated historical outgoing-looking rows, not sent.
- A persisted inbound reply without explicit context returned `ambiguous / multiple_active_task_targets` with two candidates and no routing signal. Replaying it left both targets awaiting reply, preserved the inbound record and created zero runs.
- A separate persisted inbound with a valid explicit reply context bound only the intended second target/task. Exactly one inbound run, no cross-mutation of the other target, no outgoing-task rows, no real sends, and the stack was destroyed.

This shows fail-closed **inbound task correlation**, not an end-to-end production webhook/ordinary inbox case or outbound delivery ambiguity/unknown receipt replay. No provider, worker, hosted change, merge or deployment. Keep the live acceptance checklist open.
