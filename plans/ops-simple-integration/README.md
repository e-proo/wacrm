# OPS-SIMPLE integrated review — consent, Pilot, execution, tasks
Status: review-only / DO NOT MERGE OR DEPLOY. 2026-12-12.

## Provenance
Base bba52fe4281d106f73de6069b3dd4100e8f6b0d2; review snapshot of PR #13 9290ffa44ab8ea8475d528d61ea727099f9ff832 (application and SQL 49011802485/49011802451 green). Exact PR #9 8a761a8c1a05538094a83ac6b220eadc4f34660a, #10 d3525cdead1863fb892e6253efc3ee524360eafd, #11 73b9aeb2cbc31f7acea4c06f7dd60ff533e77b02. Compared against common old base 06211e01bfea3e66cf52f3e71bc4f6e42fe81ecd: only overlap agent-tasks-panel.tsx between #9/#11; manually retained consent/owner review components and worker STOP/readiness presentation. Existing migrations 245–248 copied byte-for-byte from reviewed heads; no new numbered migration. A–D security SQL remains outside active migration directory, installed only by disposable CI. No original PR branch modified or base merge.

## Priority delivery
1. SOF-103 independent evidence vs session Pilot vs owner policy/scope vs execution gate; retain W07, suppression, identity and budget checks and final fence. Existing cutover mode name pilot is account gate, not per-session Pilot. Clarified labels; legacy contract unchanged.
2. SOF-104 observed worker readiness and STOP-only API/UI; no uncontrolled start. Preserve existing controlled TEST gate and no worker activation by this work.
3. SOF-105 shared status components, combined existing task panel with explicit independent policy sections. No second task builder or automation runtime. Creation still uses existing eligibility/outbound gate and can queue work for execution; no promise of draft-only creation. Consent editor and owner review remain separately gated.
4. SOF-106/107 next: consolidate existing health/readiness presentation and simplify existing create/preflight workflow (agent/type, route, contacts, review) with safe draft vs start contract. No relaxing guards or new activation.

## Verification
Application CI and standard migration clean replay plus SOF-114 candidate CI on exact integrated head. Integrated candidate script compares 245–248 with pinned PR blobs, does not apply them twice, runs existing W07/finalizer and extended suppression/lifecycle races. Standard migrations workflow verifies baseline (A–D not active); candidate workflow tests A–D only in disposable DB. No hosted changes, worker process, provider calls or sends. CI status pending. Browser acceptance (RTL/mobile/light/dark, actual form journey and status) and external writers not yet verified.

## Release gates
SOF-113 proposed ADR only (retention periods, actor link lifecycle and release/re-consent need approval), W07 Product/Legal and owner acceptance pending, review A–D ACL/default decisions, generate approved migration via pinned CLI, verify hosted ledger and order (245/246 already present), current TEST read-only baseline, authorized no-send TEST, then separate bounded activation/live/Production decision. Do not merge review snapshot or individual PRs until sequencing reviewed; do not deploy API without required candidate RPCs. No default-off feature switches changed. 
