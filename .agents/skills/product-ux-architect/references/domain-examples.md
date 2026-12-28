# Examples for Arabic operational products

Use as design cases, not new business rules. Verify the current project instructions, data contract and permissions. Keep UI strings in the project's localization system.

## WACRM

Read the matching sections of plans/OPS_SIMPLE_UNIFIED_OPERATIONS_UX_PERFORMANCE.md when present, plus the current feature and policy documents. Resolve discrepancies explicitly. Do not assume a proposed rollout is enabled.

- For an agent task, start with the authorized task type and agent. Show the eligible connection with override, searchable recipients, timing and a review of readiness. Aim for at most four meaningful steps after type selection in the normal valid path where the project specifies that goal. Do not transfer this target to unrelated workflows.
- For a broadcast, map dependencies between template, audience, personalization and scheduling. If personalization needs no user decision, propose summarizing it in the preview. Do not skip validation or silently convert a saved draft into a send. Show sender, eligible and excluded counts, reasons, sample rendered message and local time with zone where relevant.
- Select the one action supported by the current policy and state. Examples include «حفظ المسودة», «طلب الموافقة», «تأكيد الجدولة» or «تأكيد الإرسال». These are alternatives. A review request does not dispatch. Never infer consent, approval or readiness. Preserve tenant isolation, role checks, block lists and server policy. Recheck scope and eligibility before commitment. If recipients, sender, timing or content change, respect revision and approval rules and show any material change.
- When blocked, show the cause, authorized next step and retained work. For example «الاتصال غير متاح. اختر اتصالًا مؤهلًا للمتابعة.» Offer only actions the role can perform. Keep routing and revision constraints after start.
- Distinguish queued, accepted, delivered, failed, unknown and partial results. Example «أُضيفت الحملة إلى قائمة الانتظار» with «متابعة الحملة». Do not display «تم التسليم» on API acceptance. Avoid repeating a whole batch after partial failure. Use synthetic fixtures and mock transports for UX tests.

## POS

- Example collection for a known customer with two open debts of 3,000 and 5,000 YER. If oldest-first allocation is the current policy, a payment of 4,000 covers 3,000 then 1,000. Show the remaining balance of 4,000 before recording. Keep the allocation available for inspection without mandatory invoice-by-invoice entry.
- Retain the customer context. Show amount, currency, payment method, relevant drawer and effect. Use «تسجيل التحصيل» for posting and «طباعة السند» only once the record exists. Printing failure must not create a second payment. Offer reprinting from the saved record when supported.
- Check role, open shift, currency, precision, overpayment, changed balance and duplicate submission. Preserve audit and reversal paths. On lost connection confirm posting status from authoritative data before retry. Never invent an offline queue or assume a write failed.
- Test Arabic names, isolated phone numbers, invoice IDs and large amounts. Keep the amount and consequence readable above the mobile keyboard. Do not depend on external fonts or cloud services for local-only workflows.
