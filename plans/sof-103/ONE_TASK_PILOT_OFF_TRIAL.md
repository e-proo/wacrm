# Pilot-off single-task acceptance candidate (not published)

## Scope approved for preparation
One new manual-trigger Coverage V2 task, one owned test contact, one pinned
OpenWA session, one text message, one attempt. Pilot remains off **on that
session**. The W07 policy decision, per-session activation, current recipient
consent and exact owner approval of this task remain separate requirements.
No background polling, no change to an existing task, no scheduling, API sends,
automation or broadcast. This scope is not an authorization to send or to
publish policy; no number, task or recipient approval is recorded here.

## Proposed policy amendment (for separate review, not in runtime catalog)

**العربية:** إضافةً إلى الإرسال اليدوي المسموح في سياسة الاختبار الحالية، يمكن
في بيئة اختبار مخصصة إجراء تجربة مهمة واحدة جديدة، برسالة نصية واحدة
إلى رقم يملكه المختبر. تُختار الجلسة والجهة مسبقًا ويُسجل إذن المستلم
وموافقة المالك على المهمة نفسها. يجوز أن يكون Pilot مطفأً؛ إطفاؤه ليس موافقة.
تبقى حدود الإرسال والحظر والإيقاف وتفعيل الجلسة سارية. لا يفتح هذا الاختبار
الطابور، ولا يستأنف أي مهمة قديمة، ولا يسمح بإعادة إرسال حالة غير مؤكدة.

**English:** In addition to manual sends allowed by the current TEST policy,
a dedicated TEST deployment may perform one new task trial with one text
message to a number controlled by the tester. The session and recipient are
frozen in advance, with recipient permission and an owner decision for the
exact task. Pilot may remain off; that never grants approval. Sending limits,
suppression, emergency stop and session activation still apply. This test
does not open the queue, resume old tasks or retry an uncertain delivery.

The existing V2 and its digest remain unchanged. Do not register or publish
this draft, change an owner decision, activate a session or toggle a worker.

## What the preparation proves
- The internal trial preview reads exactly the supplied account + task,
  and account + task + target + run. It never selects from the general queue,
  claims, sends, creates an approval or exposes data from a different scope.
- The proposed test task must be new within the operator-reviewed cutoff,
  manually triggered, limited to one target/attempt, and have a queued
  outbound run. This check is advisory, not proof of approval or delivery.
- Existing owner-review and W07 tests verify that Pilot OFF is not approval:
  the review records scope only, and V2 refuses agent sends.
- The rollback-only owner-review candidate binds evidence to the sole queued
  outbound run of that task/target at review time. No queued run or an ambiguous
  selection fails closed. Reusing a request is idempotent only for the same
  unexpired record and run. This is evidence, not authorization to dispatch;
  a future finalizer must atomically recheck the operator-pinned run and consume
  its approval along with all current consent and suppression checks.

## Readiness gates before a live attempt
1. Review and test the owner-review ledger/RPC and SOF-115 final suppression
   fence together in disposable PostgreSQL. On test1 as of 2026-12-16, the
   base dispatch RPC exists, but the owner-review ledger/RPC and the reviewed
   suppression finalizer do not. Do not substitute the older dispatch RPC.
2. Implement and verify an atomic activation/finalization path for exactly
   one current owner decision, frozen task/target/run/session, recipient
   consent revision, and one attempt. The existing review-only procedure
   does not activate the execution scope. Missing, expired or revoked review,
   mismatch, queue replay or unknown result must not send.
3. Prove on isolated DB + fake provider: no claim before approval; one
   accepted receipt after approval; zero new calls on duplicate invocation;
   zero changes to an unrelated queued run or older task. Verify protection
   after a recent opt-out and on session rotation or pause.
4. Only after exact-head validation and separate release approval, pin the
   versioned wording/digest to the supported build, use the dedicated TEST
   project only and let the owner review/approve the fresh task in the app.
   Do not use an unscoped polling worker as a substitute.

## Temporary TEST control (not an authorization)

Reuse the server-side project-agnostic `WACRM_TEST_NORMAL_TASK_POLICY` switch.
Leave it unset/false on the user's current installation. Enabling this switch
only opts into Normal TEST prerequisites; the published V2 is manual-only
and it still denies agent workloads at both provider boundaries. The included
fake-provider regression checks both switch states with Pilot off, with the
final-fence review requested, and checks that not even a reservation occurs.

Do not substitute this switch for the reviewed policy, exact owner approval,
recipient eligibility, mandatory send-time suppression, or an idempotent
exact-run entry point. When these work together under isolated tests, use the
control on TEST only for the authorized newly created task, with the background
queue disabled. Outside the trial, keep the permanent account/channel controls
and hard stops, and remove the temporary dependency only after acceptance.
