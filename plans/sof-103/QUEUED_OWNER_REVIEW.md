# Approval-only review of a queued task
This slice targets the development branch only. The checked-in database SQL is
a candidate for disposable verification, not an active migration.

In the task list, a signed-in owner on a registered built-in test project
can open the review on a queued, manual, single-recipient coverage task and
confirm without starting it. The backend reads tenant and owner from the
authenticated session and refuses cross-origin writes, foreign tasks, or
stale snapshots. The database stores only the snapshot digest and audit
identifiers. A duplicate returns the existing receipt, and the receipt
does not feed any queue, reservation, worker, active policy, consent or send
path. It is not authorization to send a message or replay prior work.

Before hosted acceptance: verify isolated migrations and the route tests,
review deployment of this exact candidate to test1 only, confirm execution
state stayed unchanged, and use the authorized owner session. Do not use a
server or SQL executor to pretend to be the owner. To authorize a real send,
a separate final-path check must independently verify W07, session, recipient
consent, suppression, and the exact outbound attempt.
