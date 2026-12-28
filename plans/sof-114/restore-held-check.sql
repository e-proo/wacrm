-- Run only on the separate disposable restore database, never on hosted TEST.
BEGIN;
DO $verify$
DECLARE r record; n bigint;
BEGIN
  SELECT id,account_id,status,attempt_count,claimed_by,lease_expires_at INTO STRICT r
  FROM public.ai_agent_runs WHERE claimed_by='sof109-first' AND task_id IS NULL;
  IF r.status<>'claimed' OR r.attempt_count<>1 OR r.lease_expires_at>=now() THEN
    RAISE EXCEPTION 'Held Run state lost in restore';
  END IF;
  SELECT count(*) INTO n FROM public.ai_agent_run_events WHERE run_id=r.id AND account_id=r.account_id;
  IF public.claim_agent_run(r.id,'sof114-restore-forbidden-replay',30) IS NOT NULL THEN
    RAISE EXCEPTION 'Restored held Run replay was accepted';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_run_events WHERE run_id=r.id AND account_id=r.account_id)<>n THEN
    RAISE EXCEPTION 'Denied restored claim appended audit';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ai_runtime_policies WHERE account_id=r.account_id AND NOT task_worker_enabled AND NOT outbound_task_delivery_enabled) THEN
    RAISE EXCEPTION 'Restored execution controls not paused';
  END IF;
END
$verify$;
ROLLBACK;
