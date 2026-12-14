#!/usr/bin/env bash
# Disposable GitHub runner only. Never read credentials or link a project.
set -euo pipefail
cd "$(dirname "$0")/../.."
test "${GITHUB_ACTIONS:-}" = true
test ! -e supabase/.temp/project-ref
test ! -e supabase/.temp/linked-project.json
test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"

db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
sql() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "$1"; }
versions() { find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | cut -d_ -f1 | LC_ALL=C sort; }
ledger() { sql 'select version from supabase_migrations.schema_migrations order by version collate "C"'; }
candidate=plans/sof-104/account-outbound-cutover-candidate.sql
name=sof104_account_outbound_cutover
stage=supabase/migrations/256_sof104_account_outbound_cutover_review.sql
artifact=sof104-cutover-review
baseline=$(versions)
test "$baseline" = "$(ledger)"
test "$baseline" = "$(printf '%s\n' "$baseline" | grep -vx '256')"
test "$(sql "select to_regclass('public.whatsapp_openwa_consent_state') is not null and to_regclass('wacrm_internal.agent_task_normal_test_reservations') is not null and to_regprocedure('wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)') is null")" = t

supabase migration new --help >/dev/null
up_help=$(supabase migration up --help)
[[ "$up_help" == *--local* && "$up_help" == *--include-all* ]]
supabase migration new "$name"
mapfile -t files < <(find supabase/migrations -maxdepth 1 -type f -name "*_${name}.sql")
test "${#files[@]}" -eq 1
generated="${files[0]}"
[[ "${generated##*/}" =~ ^[0-9]{14}_sof104_account_outbound_cutover\.sql$ ]]
test ! -e "$stage"
cp "$candidate" "$generated"
mkdir -p "$artifact"
cp "$generated" "$artifact/"
mv "$generated" "$stage"
cmp "$candidate" "$stage"
test "$(git status --porcelain --untracked-files=all -- supabase/migrations)" = "?? $stage"
expected=$(printf '%s\n256\n' "$baseline" | LC_ALL=C sort)
test "$(versions)" = "$expected"

catalog() {
  sql "select md5(pg_get_functiondef('wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)'::regprocedure) || pg_get_functiondef('public.claim_agent_task_outbound_message(uuid,text,integer)'::regprocedure))"
}
verify() {
  test "$(ledger)" = "$expected"
  test "$(sql "select to_regprocedure('wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)') is not null")" = t
  test ! -e supabase/.temp/project-ref
  test ! -e supabase/.temp/linked-project.json
}
supabase migration up --local --include-all
verify
incremental=$(catalog)
echo 'SOF-104 local incremental upgrade: PASS'
supabase db reset --local --no-seed
verify
clean=$(catalog)
test "$incremental" = "$clean"
echo 'SOF-104 local clean replay and catalog parity: PASS'
{
  echo 'status=REVIEW_ONLY_NOT_APPROVED'
  printf 'source_commit=%s\n' "$(git rev-parse HEAD)"
  printf 'cli_generated_name=%s\n' "${generated##*/}"
  printf 'disposable_sequence_name=%s\n' "${stage##*/}"
  printf 'cli_version=%s\n' "$(supabase --version)"
  sha256sum "$candidate" "$stage" "$artifact/${generated##*/}"
  printf 'incremental_upgrade=PASS\nclean_replay=PASS\ncatalog=%s\n' "$clean"
} > "$artifact/manifest.txt"
