---
name: reliability-and-debugging
description: Investigate defects, CI failures, slow requests, concurrency, queues, offline operation, backup and restore, updates and rollback. Use for root cause, performance measurement, operational reliability, بطء النظام، تكرار الفشل، الاسترجاع.
---

# Reliability and Debugging

## Diagnose before changing

1. Identify the expected result, first bad observation, last known good revision, environment, dependency versions and scope of impact. For CI, verify the run corresponds to the exact revision. Start with the earliest actionable failure, not the final cascade. Do not rerun side-effecting jobs just to gather logs.
2. Reproduce with a minimal synthetic fixture and a control. Record steps, sanitized evidence and the first divergent boundary. For intermittent issues record frequency over a stated number of attempts. Separate proven facts from hypotheses.
3. Rank plausible causes by evidence. Select the cheapest observation that distinguishes the top two. Vary one input at a time. Trace a correlation ID across client, request, SQL, queue and provider as applicable. Avoid logging payloads, secrets or customer identifiers.
4. Preserve the original failure as a regression case. Correct its cause at the owning layer. Repeat the same scenario, negative control and adjacent paths. If evidence is incomplete, report uncertainty instead of declaring a root cause.

## Measure performance

Compare the same build mode, machine, dataset, network and workload. Separate cold start and warm samples. Record sample count, elapsed time and distribution where meaningful. Decompose DNS/connection, first byte, server processing, database calls, payload transfer and client rendering. Distinguish queue age from processing latency. Identify a bottleneck before proposing caching or concurrency. Include resource cost, invalidation and authorization in the tradeoff. Do not claim a percentile from a single observation.

## Prove recovery

- WACRM: use fake transports and deterministic time. Test worker restart, lease expiration, duplicate claim, timeout after provider acceptance, out-of-order events and revoked approval. Check durable state, audit trail and effect counts. Bound retries and reconcile unknown outcomes before replay. Preserve tenant isolation throughout recovery.
- POS: separate local HTTP, asset loading, database work, LAN and printing. Verify offline assets. Simulate interruption before write, after commit and before receipt. A printer failure must not repeat a collection. For installers use disposable directories, isolated ports and synthetic records. Preserve unrelated services. Verify backup integrity and separate restore evidence including business totals, files and schema.
- For deployment distinguish code rollback from incompatible data changes. Identify allowed environment, observable stop criteria, responsible owner, last known good version and validated recovery path. Keep feature activation, publishing, destructive cleanup and production changes outside diagnostic work unless separately within scope.

Return a short incident summary with impact, evidence, cause or remaining hypotheses, correction, regression result, rollback and unresolved risk. Keep commands reproducible without credentials.
