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
candidates=['ingress-evidence-candidate.sql','outreach-release-candidate.sql','task-origin-candidate.sql','task-reserve-claim-candidate.sql','task-final-fence-candidate.sql']
imports='\n'.join(r'\ir '+str(root/'plans/sof-115'/x) for x in candidates)
smoke=smoke.replace(anchor,imports+'\n'+r'\ir '+str(old/'sof103-recipient-consent-fixture.sql'))

# The original fixtures still exercise the deployed authorities behind wrappers.
reserve_old = """public.reserve_normal_test_agent_task_outbound_message_v1(run,'coverage.sourcing_message',1,'text',
   'synthetic no-send fixture',NULL,NULL,'[]',0,60,1440,true,conn,ch,m,fp)"""
reserve_new = """public.reserve_sof115_agent_task_text_fenced_v1(a,run,'sof103-ci-worker',
   (SELECT attempt_count FROM public.ai_agent_runs WHERE id=run),'normal_test','coverage.sourcing_message',1,'text',
   'synthetic no-send fixture',NULL,NULL,'[]',0,60,1440,true,NULL,conn,ch,m,fp)"""
assert smoke.count(reserve_old)==2
smoke=smoke.replace(reserve_old,reserve_new)
reserve_anchor=' result:='+reserve_new+';'
assert smoke.count(reserve_anchor)==2
reserve_guard=""" -- An old task must not leave a creating reservation behind.
 BEGIN
   INSERT INTO wacrm_internal.sof115_outreach_state(account_id,contact_id,matched,released_at)
     VALUES(a,c,true,clock_timestamp()+interval '1 day');
   result:="""+reserve_new+""";
   IF result->>'reason' IS DISTINCT FROM 'suppressed' OR EXISTS(
     SELECT 1 FROM public.ai_agent_task_outbound_messages m WHERE m.account_id=a AND m.run_id=run)
     THEN RAISE EXCEPTION 'SOF115 veto did not roll back reservation: %',result; END IF;
   RAISE EXCEPTION USING ERRCODE='ZX116',MESSAGE='discard SOF115 synthetic release before reserve';
 EXCEPTION WHEN SQLSTATE 'ZX116' THEN NULL;
 END;
"""
smoke=smoke.replace(reserve_anchor,reserve_guard+reserve_anchor,1)
claim_old="public.claim_normal_test_agent_task_outbound_message_v1(reservation,'sof103-ci-worker',180,ch,m,fp)"
claim_new="public.claim_sof115_agent_task_text_v1(reservation,'sof103-ci-worker',180,true,ch,m,fp)"
assert smoke.count(claim_old)==2
smoke=smoke.replace(claim_old,claim_new)
claim_anchor=' result:='+claim_new+";\n IF result->>'claimed'"
assert smoke.count(claim_anchor)==1
claim_guard=""" -- An old work claim must roll back to reserved; its existing typed finalizer owns settlement.
 BEGIN
   INSERT INTO wacrm_internal.sof115_outreach_state(account_id,contact_id,matched,released_at)
     VALUES(a,c,true,clock_timestamp()+interval '1 day');
   result:="""+claim_new+""";
   IF result->>'reason' IS DISTINCT FROM 'suppressed' OR NOT EXISTS(
     SELECT 1 FROM public.ai_agent_task_outbound_messages m WHERE m.id=reservation AND m.status='reserved')
     THEN RAISE EXCEPTION 'SOF115 veto did not roll back claim: %',result; END IF;
   RAISE EXCEPTION USING ERRCODE='ZX117',MESSAGE='discard SOF115 synthetic release before claim';
 EXCEPTION WHEN SQLSTATE 'ZX117' THEN NULL;
 END;
"""
smoke=smoke.replace(claim_anchor,claim_guard+claim_anchor)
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
# Keep the original dispatch and duplicate assertions, but run them with a
# database-recorded manual task created after a synthetic release cutoff.
# The real release action and retained shared opt-out are tested separately.
after_release="""  INSERT INTO wacrm_internal.sof115_outreach_state(account_id,contact_id,matched,released_at)
    SELECT a,c,true,observed_at - interval '1 microsecond'
    FROM wacrm_internal.sof115_task_origin WHERE account_id=a AND task_id=task;
  IF public.preview_sof115_agent_task_text_v1(a,reservation) IS DISTINCT FROM 'new_text_work_only'
    THEN RAISE EXCEPTION 'SOF115 final dispatch did not recognize new manual work'; END IF;
"""
smoke=smoke.replace(anchor,guard+after_release+anchor)
(scratch/'sof115-task-final-fence-smoke.sql').write_text(smoke)
PY
psql -X -v ON_ERROR_STOP=1 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -f "$dir/sof115-task-final-fence-smoke.sql"
echo 'SOF-115 bounded text veto, rolled-back marker, unchanged W07 and one-shot regression: PASS'
