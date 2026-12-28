# SOF-109 — Inbox performance evidence and operational acceptance

## Verified result and provenance

PR head `05947f3a1f13daf4fb73fe6f7910c6aa555c23cf` all CI success: [Application](https://github.com/e-proo/wacrm/actions/runs/49045148290), [Migrations](https://github.com/e-proo/wacrm/actions/runs/49045148289), [Integrated](https://github.com/e-proo/wacrm/actions/runs/49045148324) job 150860614432. The PR checkout was synthetic merge `86b173a1cb25829d7dd4e6cd76847ef5d9bf6c4e`, parents base bba52fe and head 05947f3, verified identical Git tree `974ebbf6a52d43afeeaa6dee6e6555184eef3b56`. Not a merged/deployed PR.

Independently downloaded/unpacked [migration artifact 16646747018](https://github.com/e-proo/wacrm/actions/runs/49045148324/artifacts/16646747018) SHA256 349eaf869f2df8f33e31ea6a1cd12757f5171a79215cd4879d8ede2042e6a0b4 and [benchmark 16646094842](https://github.com/e-proo/wacrm/actions/runs/49045148324/artifacts/16646094842) SHA256 a78fe519e16ad2f1e5a1fef6a343b2c7135c08ab73fcf722787640b722f7bcd2. Both match Actions metadata. All nine migration member SHA256 and Git blob hashes match their manifest, and clean/incremental catalog fingerprints and four success markers match. CI itself downloaded both archives and matched the exact checkout sources. Expiry 2026-12-20 UTC. Not release IDs, not hosted approval.

## Same-session diagnosis (402 threads, 803 messages)

PG17.6 CI. Before ANALYZE all six observed core tables had reltuples=-1 and relpages=0; after, contacts/conversations/threads 402, memberships 802, messages 803, channels 2. Diagnostic medians in milliseconds, 7 samples for auto phases and 2 for other phases; not p95:

| Variant | Counts | List | Exact | Unknown |
|---|---:|---:|---:|---:|
| Fresh auto | 228.785 | 224.761 | 15.239 | 41.444 |
| Fresh custom | 228.529 | 227.132 | 16.404 | 41.772 |
| Fresh generic | 231.649 | 225.935 | 15.956 | 41.198 |
| Fresh generic no JIT | 230.300 | 226.099 | 16.764 | 41.079 |
| Fresh generic materialized | 233.288 | 230.180 | 16.835 | 40.911 |
| Analyzed auto | 32.597 | 29.310 | 6.205 | 4.230 |
| Analyzed generic | 32.321 | 29.627 | 6.193 | 4.228 |
| Analyzed generic materialized | 32.677 | 30.008 | 6.751 | 4.305 |

Full output and byte parity, rollback passed. Refreshed statistics substantially improve same-session timing. JIT, forced custom/generic plan and additional materialization did not improve the tested scenario. **Do not promote the materialization experiment, add a speculative index or disable JIT/change global plan settings.** Previous >2s cliff was observed in a different un-analyzed repeated-definition benchmark; this diagnostic did not reproduce that exact magnitude. Nested plan evidence unavailable: server denied LOAD auto_explain. Do not claim the exact planner node or all causes proven.

## Refreshed-statistics counterbalanced benchmark

48 measured samples per operation/variant/scale, 768 total. Actual service-role RPC, identical result JSON and bytes. Compare the pre-250 wrapper and 250 wrapper within the same analyzed dataset.

| Threads | Operation | Baseline p50/p95 ms | Candidate p50/p95 ms |
|---:|---|---:|---:|
|42|active_counts|5.605/5.713|4.727/5.030|
|42|active_list|5.324/5.402|3.988/4.077|
|42|exact_filters|4.324/4.414|2.974/3.014|
|42|unknown_list|2.960/2.997|1.973/2.008|
|402|active_counts|32.825/33.871|32.234/33.075|
|402|active_list|30.400/31.384|29.320/30.231|
|402|exact_filters|7.147/7.282|6.142/6.266|
|402|unknown_list|5.251/5.301|4.242/4.296|

Decision: retain migration 250 unchanged. Synthetic SQL regression evidence passes, no additional Inbox performance candidate justified by these data. Actual browser/API/worker acceptance remains separate.

## TEST read-only observation

Pinned project pqirsnfupofhulmewakq at 2026-12-13 00:29:56 UTC: PG17.11, autovacuum/track_counts on, default analyze threshold 50 / scale factor 0.1. Twelve selected relations present; no reloptions overrides; all last_analyze/last_autoanalyze null and counters zero, database stats_reset null. Two estimated_rows=-1 (tags and contact_tags); messages estimated 770 vs n_live_tup 4, contacts 20 vs 1, conversations 21 vs 1. Estimates and counters are approximate and may reset; neither establishes an exact row count or proves a hosted query regression. Run [read-only statistics observation](inbox-statistics-preflight.sql) before and after approved no-send data load/migration. No hosted maintenance run.

## Acceptance actions

- Record exact deployed app/worker HEAD, migration ledger, representative dataset sizes and stats observation before performance tests; use approved non-customer synthetic data and maintenance boundary.
- If stats are missing/inaccurate after authorized bulk data changes, obtain explicit scoped maintenance approval for ANALYZE on only affected tables, consider locks/load, confirm refreshed estimates and compare same workload. Do not run a global ANALYZE, change autovacuum/JIT or reset counters by default.
- Capture API p50/p95 and browser LCP/INP/CLS with desktop/mobile RTL/LTR and cold/warm runs, payload/request counts, no-send worker queue/concurrency/lag and resources per baseline ADR. Record exact revision and conditions. Existing temporary-table 10k/100k test and actual 402-thread RPC are complementary, not production-scale end-to-end measurements.
- Separate CI verified from TEST and release; no real send, activation, merge or Production authorization inferred.
