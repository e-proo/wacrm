# Supabase migration history

## Canonical migration files

Supabase CLI migration history consists of files named with a 14-digit timestamp prefix:

`YYYYMMDDHHMMSS_<descriptive_slug>.sql`

Create new migrations with the repository-pinned Supabase CLI:

```bash
supabase migration new <descriptive_slug>
```

Keep the generated timestamp. Do not replace it with an issue number or a short numeric sequence.

## Numeric 245–255 files

The numeric `245_*.sql` through `255_*.sql` files are retained as review/reference snapshots only. Supabase CLI does not apply them as migration-history entries. Their presence is not evidence that the SQL has been applied to TEST or Production.

The canonical applied history is represented by the timestamped files. On 2026-12-13, the missing timestamped entries recorded in the pinned TEST project's `supabase_migrations.schema_migrations` ledger were restored verbatim to this directory. The new SOF-104 change is a separate additive timestamped migration.

## Safety and reconciliation

- Verify the exact Supabase Project ID and environment before any remote operation.
- Compare the repository migration sequence with `supabase_migrations.schema_migrations`; do not infer parity from numeric issue files.
- Never edit a migration already applied to a shared environment. Restore a missing historical file from its exact ledger SQL; implement new behavior in a new additive migration.
- Review schema, RLS, grants, policies, function security mode, callers, compatibility, rollback and TEST acceptance before any hosted application.
- CI clean replay is local verification only; it does not imply hosted TEST application, live acceptance or Production readiness.
