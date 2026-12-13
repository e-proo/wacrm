# OPS-SIMPLE — consolidated decision packet
Status: PROPOSED, no decision presumed. Prior exact c10c4f9 all three CI green and review bundle generated. Refer to [verified bundle](../sof-114/TEST_ROLLOUT_REVIEW.md) and [acceptance gate](ACCEPTANCE_GATE.md). The following separates review decisions from actual execution authorization.

| Decision | Proposed default | Required authority / evidence |
|---|---|---|
| TEST scope | Pinned pqirsnfupofhulmewakq, no real sends, no activation, no Production | Account owner explicit maintenance/migration authorization; actual deployed app/worker HEAD and process drain proof |
| W07 normal mode | Keep existing Pilot and consent restriction; no new scope, no policy publication or activation | Product/Legal/Security and owner approve current terms/digest and bounded TEST contract (SOF-54/103) |
| Runtime settings (A) | Approve deny-by-default first row and strict allowlisted patch only after existing-client compatibility; existing rows preserve flags | Owner/security review plus deployed UI/API/external writer inventory |
| Task/Run/Target (B/D) | Replace direct browser state DML with existing controlled commands; preserve read/RLS | Owner/security compatibility decision, no legacy write clients remaining |
| Outreach suppression (C) | Deny-only monotonic suppression, no release/re-consent or receipt deletion, **hold promotion until lifecycle approval** | Product/Legal/Security approved retention/actor/account/contact lifecycle (SOF-113), inbound opt-out and external writer compatibility |
| Recovery claim and generation | No legacy inbound blind retry; hold ambiguous outcomes; scoped atomic settlement and generation fences | Owner/reliability decision on first-attempt-only and expired-settlement semantics; existing transport reconciliation remains authoritative |
| Held TEST Run | Keep untouched until external evidence establishes effect/no-effect or a reviewer decides unknown hold | Authorized operator, process/provider logs, no blind replay, separate disposition approval |
| Performance / UX | Existing exact-head synthetic evidence is partial; require representative actual browser/API and worker measurements | Owner QA on exact deployed/local revision; comparative dataset/device/network, visual RTL/LTR/mobile/dark/light |
| Release | Draft remains DO NOT MERGE OR DEPLOY | Final review after approved migrations, TEST no-send acceptance and rollback/drain evidence; live sends and Production separate |

## Promotion boundaries
The full current app references all candidate RPCs, including suppression. **Do not deploy it with C withheld** or any missing candidate RPC; a partial A/B/D promotion is a distinct reviewed release and needs a matching app revision. Do not simply remove or bypass a feature gate. First verify approved source blobs, ledger and catalog, exact deployment revisions, no-send controls and maintenance. Generate approved release files using the pinned CLI, never use disposable 251–259 as hosted IDs. If C is not approved, continue review/QA or prepare a separately scoped paired release; no ad hoc cherry-pick/deploy authorization.

## Owner response needed before any hosted write
Record exact approval scope and named reviewers for each row, approved migration sequence, deployed runtime identities, and proof of maintenance. The owner can approve engineering review work separately from policy/legal decisions. Approval for TEST no-send does not authorize actual outbound sends, worker activation, retention deletion, Production, or merging the Draft. Unknown evidence remains a blocker; do not bypass via direct SQL reset.

## Engineering evidence update — 2026-12-13
[Verified 05947f3 performance and artifact evidence](../sof-109/INBOX_PERFORMANCE_ACCEPTANCE.md). Keep migration 250; no new performance SQL candidate justified by current diagnostic. Owner decisions above remain outstanding, including explicit TEST-only no-send maintenance/migration authorization and separate policy/legal review. Latest read-only TEST gate false. Do not approve retention by inference from CI fixture reset.

## Owner authorization update — 2026-12-13
TEST-only no-send maintenance and coordinated preparation explicitly authorized; legal/W07, retention and held Run disposition are separately reserved. The existing audited task cutover has been disabled and verified. See [maintenance checkpoint](TEST_MAINTENANCE_CHECKPOINT.md). All other evidence and promotion gates remain. No hosted migration or app deployment yet.


## 2026-12-13 — TEST maintenance prefix applied
Owner confirmed WACRM stopped. Existing contiguous 247–250 function-only migrations applied on pinned TEST pqirsnfupofhulmewakq and individually verified; exact hosted ledger 20261213010732, 20261213010821, 20261213010831, 20261213010841 (count 180). Six source bodies and service-only ACLs match Git. Eight read-only Inbox smoke cases plus service-role valid actor and denied unknown actor/account checks passed. Full conservative gate remains false, held Run unchanged, no worker/transport invocation or data/retention/activation changes. A/B/D/C and D1–D5 candidates not applied; no application deploy/merge. Scoped pre-change function snapshot is not a full DB backup. See `plans/ops-simple-integration/TEST_247_250_APPLIED.md` for evidence and limits.


## 2026-12-13 — independent recovery feasibility
Owner-confirmed stopped TEST, pinned pqirsnfupofhulmewakq, ledger 250 / 20261213010841 (180 entries), paused worker/outbound disabled. Exact reviewed D1–D5 SQL bodies (five files, 13 functions including replacement claim) executed within one explicit rollback-only transaction at 01:15 UTC, bounded 2s lock/30s statement timeout. Verified service-only EXECUTE, invoker except existing claim, A/C absent, 13/13 missing-account/run no-op/denial assertions as service_role. No real Run ID or fixture insert, no provider/worker invocation. Independent post-ROLLBACK observation confirmed all 12 new RPCs absent, claim MD5 21b72a69a672450c53e4a65b64eafff4 unchanged, held state unchanged, ledger 180 unchanged, flags preserved. Not a migration or positive-path/worker acceptance. Add independent disposable CI 250 -> D1–D5 upgrade and clean replay with existing recovery/crash/audit/generation smokes, unchanged legacy table ACLs, pinned CLI 2.113.0 generated review provenance, full baseline reset before original A/B/D/C integration. No active migration or app changes, no partial deploy of full integrated app. New CI pending; promotion/paired runtime and independent decisions remain.
