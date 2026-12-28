-- Shared local-only account fixture for Phase 14-17 smokes that exercise
-- an existing TEST-like account without creating their own auth identity.
--
-- The GitHub Migrations job runs against an ephemeral local Supabase database.
-- This row is never applied as a migration and never touches hosted TEST/PROD.
insert into auth.users (id,email,raw_user_meta_data)
values (
  '00000000-0000-4000-8000-000000001417',
  'agent-task-shared-smoke@example.test',
  '{"full_name":"Agent Task Shared Smoke"}'::jsonb
)
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1
    from public.profiles
    where user_id='00000000-0000-4000-8000-000000001417'::uuid
  ) then
    raise exception 'AGENT_TASK_SHARED_SMOKE_PROFILE_MISSING';
  end if;
end
$$;

-- Agent Task outbound claim fixtures require an explicit WhatsApp scope row.
INSERT INTO public.ai_agent_scope_controls(
  account_id,scope_type,scope_key,is_enabled,
  daily_run_limit,daily_target_limit,daily_message_limit,created_by
)
SELECT profile.account_id,'channel','whatsapp',true,1000,1000,1000,profile.user_id
FROM public.profiles AS profile
WHERE profile.user_id='00000000-0000-4000-8000-000000001417'::uuid
ON CONFLICT(account_id,scope_type,scope_key) DO UPDATE SET
  is_enabled=true,daily_run_limit=1000,daily_target_limit=1000,
  daily_message_limit=1000,updated_at=clock_timestamp();
