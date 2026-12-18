-- Disposable CI fixture ONLY. No real recipients, task, run, session or provider.
INSERT INTO auth.users (id,email,raw_user_meta_data) VALUES
('00000000-0000-4000-8000-000000001141','sof114-owner-a@example.test','{"full_name":"SOF114 Owner A"}'),
('00000000-0000-4000-8000-000000001142','sof114-owner-b@example.test','{"full_name":"SOF114 Owner B"}'),
('00000000-0000-4000-8000-000000001143','sof114-agent-a@example.test','{"full_name":"SOF114 Agent A"}'),
('00000000-0000-4000-8000-000000001144','sof114-admin-a@example.test','{"full_name":"SOF114 Admin A"}'),
('00000000-0000-4000-8000-000000001145','sof114-viewer-a@example.test','{"full_name":"SOF114 Viewer A"}');
UPDATE public.profiles SET
 account_id=(SELECT account_id FROM public.profiles WHERE user_id='00000000-0000-4000-8000-000000001141'),
 account_role=CASE user_id
 WHEN '00000000-0000-4000-8000-000000001143'::uuid THEN 'agent'::public.account_role_enum
 WHEN '00000000-0000-4000-8000-000000001144'::uuid THEN 'admin'::public.account_role_enum
 ELSE 'viewer'::public.account_role_enum END
WHERE user_id IN ('00000000-0000-4000-8000-000000001143','00000000-0000-4000-8000-000000001144','00000000-0000-4000-8000-000000001145');
DO $fixture$
BEGIN
  IF (SELECT count(*) FROM public.profiles WHERE user_id IN ('00000000-0000-4000-8000-000000001141','00000000-0000-4000-8000-000000001142','00000000-0000-4000-8000-000000001143','00000000-0000-4000-8000-000000001144','00000000-0000-4000-8000-000000001145')) <> 5 THEN
    RAISE EXCEPTION 'fixture profiles missing';
  END IF;
END;
$fixture$;
