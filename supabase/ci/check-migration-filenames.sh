#!/usr/bin/env bash
set -euo pipefail

shopt -s nullglob
bad=0
for file in supabase/migrations/*.sql; do
  base="$(basename "$file")"
  if [[ "$base" =~ ^[0-9]{14}_[a-z0-9_]+\.sql$ ]]; then
    continue
  fi
  if head -n 5 "$file" | grep -q 'REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION'; then
    echo "Reference-only SQL snapshot (ignored by Supabase CLI): $base"
    continue
  fi
  echo "::error file=$file::Migration filename must use a 14-digit timestamp or be explicitly marked reference-only."
  bad=1
done
exit "$bad"
