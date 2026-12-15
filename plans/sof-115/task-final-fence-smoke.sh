#!/usr/bin/env bash
# Execute the exact existing Normal TEST fixture through the candidate wrapper.
# Never run against a configured project or database URL.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
cd "$root"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
python3 - "$root" "$dir" <<'PY'
from pathlib import Path
import sys
root, scratch=map(Path,sys.argv[1:])
old=root/'supabase/ci'
smoke=(old/'sof103-normal-test-policy-candidate-smoke.sql').read_text()
anchor=r'\ir sof103-recipient-consent-fixture.sql'
assert smoke.count(anchor)==1
candidates=['ingress-evidence-candidate.sql','outreach-release-candidate.sql','task-origin-candidate.sql','task-final-fence-candidate.sql']
imports='\n'.join(r'\ir '+str(root/'plans/sof-115'/x) for x in candidates)
smoke=smoke.replace(anchor,imports+'\n'+r'\ir '+str(old/'sof103-recipient-consent-fixture.sql'))
fn='public.begin_normal_test_agent_task_dispatch_v1'
assert smoke.count(fn+'(')==5
smoke=smoke.replace(fn+'(','public.begin_sof115_normal_agent_task_text_dispatch_v1(')
anchor=" IF public.begin_sof115_normal_agent_task_text_dispatch_v1(a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)\n  IS DISTINCT FROM 'normal_test_dispatch_started'"
assert smoke.count(anchor)==1
guard=""" -- An older work item must be stopped and the provisional marker undone.
 BEGIN
   INSERT INTO wacrm_internal.sof115_outreach_state(account_id,contact_id,matched,released_at)
     VALUES(a,c,true,clock_timestamp()+interval '1 day');
   IF public.preview_sof115_agent_task_text_v1(a,reservation) IS DISTINCT FROM 'old_work'
     THEN RAISE EXCEPTION 'SOF115 old task fixture is not old'; END IF;
   IF public.begin_sof115_normal_agent_task_text_dispatch_v1(a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
     IS DISTINCT FROM 'suppressed' THEN RAISE EXCEPTION 'SOF115 admitted old work at final fence'; END IF;
   IF EXISTS (SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations r
     WHERE r.reservation_id=reservation AND r.dispatch_started_at IS NOT NULL)
     THEN RAISE EXCEPTION 'SOF115 veto left a dispatch marker'; END IF;
   RAISE EXCEPTION USING ERRCODE='ZX115',MESSAGE='discard SOF115 synthetic release';
 EXCEPTION WHEN SQLSTATE 'ZX115' THEN NULL;
 END;
"""
smoke=smoke.replace(anchor,guard+anchor)
(scratch/'sof115-task-final-fence-smoke.sql').write_text(smoke)
PY
psql -X -v ON_ERROR_STOP=1 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -f "$dir/sof115-task-final-fence-smoke.sql"
echo 'SOF-115 bounded text veto, rolled-back marker, unchanged W07 and one-shot regression: PASS'
