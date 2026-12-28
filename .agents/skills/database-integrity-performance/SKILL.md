---
name: database-integrity-performance
description: Design or review PostgreSQL, Supabase, MySQL and MariaDB schemas, queries, indexes, transactions, accounting invariants and data migrations. Use for SQL performance, concurrency, reconciliation, ترحيلات، فروقات مالية، بطء الاستعلامات.
---

# Database Integrity and Performance

## Start with the facts

Read the actual engine version, schema, constraints, migration history, policies, relevant writers, readers, reports and tests. Use the installed Supabase PostgreSQL guidance when relevant. Keep engine-specific SQL separate. Never assume a managed database is disposable. Use synthetic or approved masked data on an isolated target. Writing a migration does not authorize applying it to a shared database.

## Model the invariant

- Define row grain, key scope, optionality, ownership, lifecycle, precision and units. State the expected arithmetic and uniqueness property before writing queries. Favor constraints backed by a precondition check for existing rows.
- Map the transaction owner, connection, locks in a stable order, expected row counts, conflict handling, audit record and failure exit. Recheck mutable values under the same transaction. Keep network and printer calls outside. Treat a lost commit response as uncertain until reconciled by a durable reference.
- Test two sessions racing for the last available amount or job. Pause one after reading and advance the other. Assert valid durable totals and exact effect counts. Retry a whole transaction only for confirmed transient rollback, with bounded attempts and idempotent effects.
- For reporting, join tables at the requested grain. Use a fixture with two items and two payments to expose multiplied totals. Test missing rows, NULL, zero, refunds, timestamps on period boundaries and deterministic tie-breaking.

## Engine and domain specifics

**WACRM** — Add a new numbered Supabase migration. Keep historical files unchanged. Verify tenant keys on relationships and filters, grants, RLS and any privileged procedure against project policy. Separate the ordinary user context from service work. Verify allowed and denied operations across workspaces with isolated fixtures. Confirm queued work cannot adopt a different approval revision.

**POS** — Use CI4 model builders and automatic prefixes. Follow AGENTS.md for transaction ownership. If a model can return false without a SQL error, use manual transaction mode on the same connection. Check begin before writing, each result, affected rows as appropriate, transStatus and commit. Handle failed commit per project conventions. Balance transaction depth on every exit. Never mix transaction modes. Anticipate DDL implicit commits.

Parse locale amounts once. Keep canonical decimals, explicit scales, verified FX units and project rounding. Check that allocations sum to the posted amount under the approved policy and match outstanding balances. For cash verify the matching shift entry exactly once. For non-cash use the correct ledger. Test partial returns, audited reversals and reprints. Never silently post an excess payment or rewrite historical costs.

## Performance and migration evidence

1. Fix the dataset size, skew, selectivity, query, parameters and baseline. Compare estimated and actual rows, scans, sorts, round trips, latency distribution and lock waits. Plan execution can run the query. Use non-executing plans first and restrict execution to safe fixtures.
2. Address fan-out, repeated calls and unbounded reads before adding indexes. Justify index column order against filters, ordering and measured plans. Measure write overhead and storage. Check overlapping indexes and representative tenants or store sizes.
3. For a breaking change sequence compatible expansion, bounded resumable backfill, reconciliation, reader/writer transition and later removal. Test clean install and upgrade from populated prior state. Check old client compatibility, lock impact, counts, totals and orphan rows.
4. Distinguish application rollback, data repair and restore. Verify restoration on an isolated copy when required. Never infer recoverability from backup creation alone. Report commands, environment, measurements and untested cases without exposing data.
