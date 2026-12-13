#!/usr/bin/env bash
# Synthetic database backup/restore only. Never accepts a connection or project argument.
set -Eeuo pipefail
stage=preflight
trap 'printf "SOF-114 restore drill failed: stage=%s line=%s exit=%s\n" "$stage" "$LINENO" "$?" >&2' ERR
fail(){ printf '%s: %s\n' "$stage" "$1" >&2; exit 1; }
check(){ local msg=$1; shift; "$@" || fail "$msg"; }
check 'Disposable runner required' test "${GITHUB_ACTIONS:-}" = true
check 'GitHub-hosted runner required' test "${RUNNER_ENVIRONMENT:-}" = github-hosted
check 'Runner temp required' test -n "${RUNNER_TEMP:-}"
check 'Runner temp not a directory' test -d "$RUNNER_TEMP"
check 'Unexpected CLI version' test "$(supabase --version)" = 2.113.0
check 'Linked metadata present' test ! -e supabase/.temp/project-ref
check 'Linked metadata present' test ! -e supabase/.temp/linked-project.json
check 'Migration checkout must be clean' test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
check 'No arguments permitted' test "$#" = 0
container=supabase_db_wacrm
source=postgres
target=sof114_restore_drill
# All clients execute INSIDE the known local Supabase Postgres container.
# No ambient connection string, project link, provider secret or hosted access.
local_docker(){ docker --host unix:///var/run/docker.sock "$@"; }
local_docker inspect --format '{{.State.Running}}' "$container" | grep -Fx true >/dev/null
dbexec(){ local_docker exec -i -e PGHOST=127.0.0.1 -e PGPORT=5432 -e PGUSER=postgres -e PGPASSWORD=postgres -e PGDATABASE=postgres -e PGOPTIONS='-c timezone=UTC' "$container" "$@"; }
# Backup/restore needs the pre-existing local administrator to preserve owners
# (including auth). Never grant postgres membership or change role attributes.
# The fixed password is the disposable CLI database's default, not a hosted secret.
adminexec(){ local_docker exec -i -e PGHOST=127.0.0.1 -e PGPORT=5432 -e PGUSER=supabase_admin -e PGPASSWORD=postgres -e PGDATABASE=postgres -e PGOPTIONS='-c timezone=UTC' "$container" "$@"; }
sql(){ local d=$1; shift; dbexec psql -X -qAt -v ON_ERROR_STOP=1 --dbname="$d" "$@"; }
check 'Unexpected source DB' test "$(sql "$source" -c 'select current_database()')" = postgres
check 'Unexpected PostgreSQL major' test "$(sql "$source" -c "select current_setting('server_version_num')::int/10000")" = 17
check 'Local backup/restore administrator unavailable' test "$(adminexec psql -X -qAt -v ON_ERROR_STOP=1 --dbname="$source" -c "select current_user='supabase_admin' and session_user='supabase_admin' and (select rolsuper from pg_roles where rolname=current_user)")" = t
check 'Target database already exists' test "$(sql "$source" -c "select count(*) from pg_database where datname='$target'")" = 0
check 'Tracked 255 prefix required' test "$(sql "$source" -c "select count(*) from supabase_migrations.schema_migrations where version='255'")" = 1
check 'Clean source must have no auth users' test "$(sql "$source" -c 'select count(*) from auth.users')" = 0
check 'Clean source must have no Run rows' test "$(sql "$source" -c 'select count(*) from public.ai_agent_runs')" = 0
check 'Unexpected existing synthetic user' test "$(sql "$source" -c "select count(*) from auth.users where id='00000000-0000-4000-8000-000000001141'")" = 0
check 'A/C must be absent' test "$(sql "$source" -c "select to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') is null and to_regprocedure('public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)') is null and to_regclass('wacrm_internal.outreach_suppression_receipts') is null")" = t
umask 077
tmp=$(mktemp -d "$RUNNER_TEMP/sof114-restore.XXXXXXXX")
created=false
cleanup(){
  if [[ "$created" = true ]]; then
    sql "$source" -c "DROP DATABASE $target" >/dev/null || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
artifact=sof114-restore-review
mkdir -p "$artifact"
snapshot(){ sql "$1" < plans/sof-114/runtime-rollout-preflight.sql | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const o=JSON.parse(s);delete o.observed_at;process.stdout.write(JSON.stringify(o)+"\n")})'; }
fixture_hash(){ sql "$1" < plans/sof-114/restore-fixture-fingerprint.sql; }
security_hash(){ sql "$1" < plans/sof-114/restore-security-fingerprint.sql; }
# The raw ACL array ordering is useful for hosted drift detection but can differ
# on a logical restore. Compare normalized grantor/grantee/privilege/option
# tuples separately, retaining all RLS, effective ACL and data assertions.
restore_snapshot(){ node --input-type=module - "$1" <<'JS'
import {readFileSync} from 'node:fs'
const o=JSON.parse(readFileSync(process.argv[2],'utf8'))
for(const c of o.cutover_catalog)delete c.acl_md5
process.stdout.write(JSON.stringify(o)+'\n')
JS
}
stage=acl-normalization-preflight
check 'ACL normalization regression failed' test "$(sql "$source" < plans/sof-114/restore-acl-smoke.sql)" = t
echo 'ACL normalization (NULL, empty, default, explicit grant and order): PASS'
stage=seed-synthetic
sql "$source" -1 < plans/sof-114/runtime-settings-fixture.sql
sql "$source" < plans/sof-114/restore-held-fixture.sql
sql "$source" < plans/sof-114/restore-held-check.sql
echo 'Synthetic held Run and STOP fixture: PASS'
stage=source-data-fingerprint
snapshot "$source" > "$tmp/source.json"
fixture_hash "$source" > "$tmp/source-fixture.sha"
stage=source-security-fingerprint
security_hash "$source" > "$tmp/source-security.sha"
check 'Invalid source security fingerprint' test "$(wc -c < "$tmp/source-security.sha")" = 33
echo 'Source data and security fingerprints: PASS'
stage=dump
started=$(date +%s)
adminexec pg_dump --format=custom --dbname="$source" > "$tmp/database.dump"
dump_seconds=$(($(date +%s)-started))
check 'Empty dump' test -s "$tmp/database.dump"
dump_sha=$(sha256sum "$tmp/database.dump" | cut -d' ' -f1)
dump_bytes=$(wc -c < "$tmp/database.dump")
echo 'Logical backup archive created: PASS'
stage=restore
# Fresh empty DB in the same isolated PG17 cluster. Existing cluster roles
# are deliberately reused; no role/password changes and no app/worker connects.
sql "$source" -c "CREATE DATABASE $target TEMPLATE template0" >/dev/null
created=true
started=$(date +%s)
adminexec pg_restore --exit-on-error --single-transaction --dbname="$target" < "$tmp/database.dump"
restore_seconds=$(($(date +%s)-started))
check 'Dump changed during restore' test "$(sha256sum "$tmp/database.dump" | cut -d' ' -f1)" = "$dump_sha"
echo 'Logical archive restoration: PASS'
stage=restored-data-fingerprint
snapshot "$target" > "$tmp/restored.json"
fixture_hash "$target" > "$tmp/restored-fixture.sha"
stage=restored-security-fingerprint
security_hash "$target" > "$tmp/restored-security.sha"
check 'Invalid restored security fingerprint' test "$(wc -c < "$tmp/restored-security.sha")" = 33
check 'Restored ownership/ACL fingerprint differs' cmp "$tmp/source-security.sha" "$tmp/restored-security.sha"
echo 'Normalized ownership and grant parity: PASS'
stage=restored-snapshot-parity
restore_snapshot "$tmp/source.json" > "$tmp/source-normalized.json"
restore_snapshot "$tmp/restored.json" > "$tmp/restored-normalized.json"
# Report only differing top-level field names, never raw snapshots.
node --input-type=module - "$tmp/source-normalized.json" "$tmp/restored-normalized.json" <<'JS'
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
const [a,b]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,'utf8')))
const differences=[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>!isDeepStrictEqual(a[k],b[k]))
if(differences.length){console.error('Restore snapshot mismatch: '+differences.join(', '));process.exit(1)}
JS
cmp "$tmp/source-fixture.sha" "$tmp/restored-fixture.sha"
sql "$target" < plans/sof-114/restore-held-check.sql
echo 'Restored data, catalog and held replay check: PASS'
stage=restored-abd
# Apply exact candidate SQL only to the disposable restore DB, never the source.
# This is behavior rehearsal, not migration ledger promotion.
for f in runtime-settings task-run-control task-target-control; do
  sql "$target" -1 < "plans/sof-114/$f-candidate.sql"
done
sql "$target" -v abd_only=1 < plans/sof-114/integrated-migration-catalog.sql > "$artifact/restored-abd-catalog.sha"
sql "$target" -v abd_only=1 -v recovery_fingerprint_only=1 < plans/sof-114/integrated-migration-catalog.sql > "$tmp/recovery.sha"
cmp "$tmp/recovery.sha" sof109-recovery-only-review/final-catalog.sha
sql "$target" < plans/sof-114/restore-held-check.sql
fixture_hash "$target" > "$tmp/upgraded-fixture.sha"
cmp "$tmp/source-fixture.sha" "$tmp/upgraded-fixture.sha"
snapshot "$target" > "$tmp/upgraded.json"
node --input-type=module - "$tmp/source.json" "$tmp/upgraded.json" <<'JS'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const [before,after]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,'utf8')))
for(const key of ['cutover_data','cutover_ledger','recovery_catalog','policies','blockers','conservative_quiescence_snapshot_pass']){
  assert.deepEqual(after[key],before[key],key)
}
for(const c of before.cutover_catalog)assert.equal(after.cutover_catalog.find(x=>x.name===c.name)?.rls_md5,c.rls_md5,c.name)
assert.deepEqual(after.cutover_catalog.find(x=>x.name==='ai_outreach_contact_controls'),before.cutover_catalog.find(x=>x.name==='ai_outreach_contact_controls'))
assert.equal(after.suppression_receipts_present,false)
assert.equal(after.paired_release_rpcs.find(x=>x.name==='outreach_suppression').present,false)
JS
# Existing policy/held Run must survive a legitimate settings patch.
# All modifications here roll back; no activation or real transport.
stage=restored-runtime-patch
sql "$target" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
DO $check$
DECLARE a uuid; actor uuid := '00000000-0000-4000-8000-000000001141';
BEGIN
  SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=actor;
  IF public.update_account_runtime_settings_v1(a,actor,'{"max_runs_per_minute":33}',false) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Restored settings update failed';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ai_runtime_policies WHERE account_id=a AND max_runs_per_minute=33 AND NOT task_worker_enabled AND NOT outbound_task_delivery_enabled) THEN
    RAISE EXCEPTION 'Restored settings update changed control boundary';
  END IF;
END
$check$;
ROLLBACK;
SQL
stage=restored-task-run-smoke
sql "$target" < plans/sof-114/task-run-control-smoke.sql
sql "$target" < plans/sof-114/restore-held-check.sql
snapshot "$target" > "$tmp/after-smokes.json"
cmp "$tmp/upgraded.json" "$tmp/after-smokes.json"
fixture_hash "$target" > "$tmp/after-smokes-fixture.sha"
cmp "$tmp/upgraded-fixture.sha" "$tmp/after-smokes-fixture.sha"
stage=source-unchanged
snapshot "$source" > "$tmp/source-after.json"
cmp "$tmp/source.json" "$tmp/source-after.json"
security_hash "$source" > "$tmp/source-after-security.sha"
cmp "$tmp/source-security.sha" "$tmp/source-after-security.sha"
fixture_hash "$source" > "$tmp/source-after-fixture.sha"
cmp "$tmp/source-fixture.sha" "$tmp/source-after-fixture.sha"
stage=cleanup-and-reset
sql "$source" -c "DROP DATABASE $target" >/dev/null
created=false
check 'Restore database remains' test "$(sql "$source" -c "select count(*) from pg_database where datname='$target'")" = 0
# Restore clean tracked prefix on runner for the existing A/B/D/C tests.
supabase db reset --local --no-seed
check 'Synthetic fixture survived runner reset' test "$(sql "$source" -c "select count(*) from auth.users where id='00000000-0000-4000-8000-000000001141'")" = 0
sql "$source" < plans/sof-109/recovery-only-catalog.sql > "$tmp/final-recovery.sha"
cmp "$tmp/final-recovery.sha" sof109-recovery-only-review/final-catalog.sha
check 'Linked metadata appeared' test ! -e supabase/.temp/project-ref
check 'Linked metadata appeared' test ! -e supabase/.temp/linked-project.json
check 'Migration files changed' test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
# Never upload the dump, raw SQL, fixture snapshots or customer data.
printf 'status=DISPOSABLE_SYNTHETIC_ONLY\nsource_commit=%s\npostgres_major=17\ndump_sha256=%s\ndump_bytes=%s\ndump_seconds=%s\nrestore_seconds=%s\n' "$(git rev-parse HEAD)" "$dump_sha" "$dump_bytes" "$dump_seconds" "$restore_seconds" > "$artifact/manifest.txt"
printf 'restore=PASS\nsource_restore_parity=PASS\nheld_replay_denied=PASS\nrestored_abd=PASS\nsource_unchanged=PASS\nclean_prefix_restored=PASS\n' > "$artifact/result.txt"
echo 'Synthetic logical dump/restore, restored A/B/D and held-replay regression: PASS'
