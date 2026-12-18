-- Local disposable CI database only, with the candidate installed and two
-- distinct fixture accounts, one owner/admin in A and one agent/viewer in A.
-- psql -v account_a=... -v account_b=... -v admin_a=... -v low_role_a=... -f this-file
-- Never run against hosted Supabase. All fixture mutations are rolled back.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('sof114.account_a', :'account_a', true),
       set_config('sof114.account_b', :'account_b', true),
       set_config('sof114.admin_a', :'admin_a', true),
       set_config('sof114.low_role_a', :'low_role_a', true);
DO $test$
DECLARE r text; privilege text; c record;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH privilege IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
      IF has_table_privilege(r,'public.ai_runtime_policies',privilege) THEN
        RAISE EXCEPTION 'Unexpected direct % for %',privilege,r;
      END IF;
    END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='public.ai_runtime_policies'::regclass AND attnum>0 AND NOT attisdropped LOOP
      IF has_column_privilege(r,'public.ai_runtime_policies',c.attname,'INSERT') OR
         has_column_privilege(r,'public.ai_runtime_policies',c.attname,'UPDATE') THEN
        RAISE EXCEPTION 'Unexpected direct column write for %',r;
      END IF;
    END LOOP;
    IF has_function_privilege(r,'public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE') THEN
      RAISE EXCEPTION 'Browser RPC access for %',r;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Service RPC unavailable';
  END IF;
  IF NOT has_table_privilege('authenticated','public.ai_runtime_policies','SELECT') THEN
    RAISE EXCEPTION 'Read compatibility broken';
  END IF;
  -- Preflight dependencies of the invoker RPC before testing role behavior.
  IF NOT has_column_privilege('service_role','public.profiles','user_id','SELECT')
     OR NOT has_column_privilege('service_role','public.profiles','account_id','SELECT')
     OR NOT has_column_privilege('service_role','public.profiles','account_role','SELECT')
     OR NOT has_column_privilege('service_role','public.profiles','full_name','UPDATE')
     OR NOT has_table_privilege('service_role','public.ai_runtime_policies','SELECT')
     OR NOT has_table_privilege('service_role','public.ai_runtime_policies','INSERT')
     OR NOT has_table_privilege('service_role','public.ai_runtime_policies','UPDATE')
     OR NOT has_table_privilege('service_role','public.ai_agent_task_worker_control_events','SELECT')
     OR NOT has_table_privilege('service_role','public.ai_agent_task_worker_control_events','INSERT') THEN
    RAISE EXCEPTION 'Invoker RPC dependency ACL incomplete';
  END IF;
  IF current_setting('sof114.account_a') = current_setting('sof114.account_b') THEN RAISE EXCEPTION 'Distinct fixture accounts required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id=current_setting('sof114.admin_a')::uuid AND account_id=current_setting('sof114.account_a')::uuid AND account_role IN ('admin','owner')) OR
     NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id=current_setting('sof114.low_role_a')::uuid AND account_id=current_setting('sof114.account_a')::uuid AND account_role IN ('agent','viewer')) THEN
    RAISE EXCEPTION 'Fixture roles invalid';
  END IF;
END $test$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',current_setting('sof114.admin_a'),true);
DO $test$
BEGIN
  BEGIN
    PERFORM public.update_account_runtime_settings_v1(current_setting('sof114.account_a')::uuid,current_setting('sof114.admin_a')::uuid,'{}',false);
    RAISE EXCEPTION 'Browser RPC accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.ai_runtime_policies SET task_worker_enabled=false WHERE account_id=current_setting('sof114.account_a')::uuid;
    RAISE EXCEPTION 'Direct update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    DELETE FROM public.ai_runtime_policies WHERE account_id=current_setting('sof114.account_a')::uuid;
    RAISE EXCEPTION 'Direct delete accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.ai_runtime_policies(account_id,task_worker_enabled) VALUES(current_setting('sof114.account_a')::uuid,false);
    RAISE EXCEPTION 'Direct insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $read_seed$
BEGIN
  -- Different tenant row for actual RLS checks; no execution permissions.
  INSERT INTO public.ai_runtime_policies(account_id,task_worker_enabled,outbound_task_delivery_enabled)
  VALUES(current_setting('sof114.account_b')::uuid,false,false);
END
$read_seed$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
DECLARE a uuid:=current_setting('sof114.account_a')::uuid;
        b uuid:=current_setting('sof114.account_b')::uuid;
        actor uuid:=current_setting('sof114.admin_a')::uuid;
        low_actor uuid:=current_setting('sof114.low_role_a')::uuid;
        n bigint; bad jsonb;
BEGIN
  PERFORM public.update_account_runtime_settings_v1(a,actor,'{"max_runs_per_minute":31,"daily_input_token_budget":5}',false);
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_policies WHERE account_id=a AND NOT task_worker_enabled AND NOT outbound_task_delivery_enabled) THEN
    RAISE EXCEPTION 'Initial policy must be disabled';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_task_worker_control_events WHERE account_id=a AND NOT enabled AND changed_by=actor) <> 1 THEN
    RAISE EXCEPTION 'Initial policy audit must occur once';
  END IF;
  PERFORM public.set_agent_task_worker_enabled(a,actor,false);
  SELECT count(*) INTO n FROM public.ai_agent_task_worker_control_events WHERE account_id=a;
  PERFORM public.update_account_runtime_settings_v1(a,actor,'{"daily_output_token_budget":0}',false);
  PERFORM public.update_account_runtime_settings_v1(a,actor,'{"daily_input_token_budget":null}',false);
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_policies WHERE account_id=a AND NOT task_worker_enabled AND max_runs_per_minute=31 AND daily_input_token_budget IS NULL AND daily_output_token_budget=0) THEN
    RAISE EXCEPTION 'Partial update or STOP preservation failed';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_task_worker_control_events WHERE account_id=a) <> n THEN
    RAISE EXCEPTION 'Ordinary updates generated worker control events';
  END IF;
  BEGIN
    PERFORM public.update_account_runtime_settings_v1(b,actor,'{}',false);
    RAISE EXCEPTION 'Cross-tenant actor accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'forbidden' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.update_account_runtime_settings_v1(a,low_actor,'{}',false);
    RAISE EXCEPTION 'Low role accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'forbidden' THEN RAISE; END IF;
  END;
  FOREACH bad IN ARRAY ARRAY['{"task_worker_enabled":true}'::jsonb,'{"outbound_task_delivery_enabled":true}'::jsonb,'{"account_id":"x"}'::jsonb,'{"max_runs_per_minute":1.5}'::jsonb,'{"kill_switch":null}'::jsonb,'{"daily_input_token_budget":-1}'::jsonb] LOOP
    BEGIN
      PERFORM public.update_account_runtime_settings_v1(a,actor,bad,false);
      RAISE EXCEPTION 'Invalid patch accepted';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM NOT IN ('unsupported_runtime_field','invalid_runtime_boolean','invalid_runtime_number','invalid_runtime_number_range') THEN RAISE; END IF;
    END;
  END LOOP;
END $test$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',current_setting('sof114.admin_a'),true);
DO $read_check$
BEGIN
  IF (SELECT count(*) FROM public.ai_runtime_policies WHERE account_id=current_setting('sof114.account_a')::uuid) <> 1 THEN
    RAISE EXCEPTION 'Own admin read denied';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ai_runtime_policies WHERE account_id=current_setting('sof114.account_b')::uuid) THEN
    RAISE EXCEPTION 'Cross-tenant runtime policy visible';
  END IF;
END
$read_check$;
SELECT set_config('request.jwt.claim.sub',current_setting('sof114.low_role_a'),true);
DO $read_check$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ai_runtime_policies WHERE account_id=current_setting('sof114.account_a')::uuid) THEN
    RAISE EXCEPTION 'Low-role runtime policy visible';
  END IF;
END
$read_check$;
RESET ROLE;
ROLLBACK;
