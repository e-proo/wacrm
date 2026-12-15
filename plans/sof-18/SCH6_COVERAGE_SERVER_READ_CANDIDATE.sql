-- SOF-18 QA candidate, APPLY ONLY TO THE DISPOSABLE CI STACK.
-- Canonical replay was missing runtime read columns (HTTP 403 / SQLSTATE 42501).
-- These are the read columns used by the existing Coverage V2 scheduler entry
-- point. No writes, browser grants, JWT changes or RLS policy changes.
BEGIN;
GRANT SELECT(account_id,multi_agent_enabled,admin_plane_enabled,native_tools_enabled,proposal_tools_enabled,recovery_worker_enabled,outbound_task_delivery_enabled,kill_switch,max_runs_per_minute,daily_input_token_budget,daily_output_token_budget,daily_message_budget,daily_estimated_provider_cost_micros)
  ON public.ai_runtime_policies TO service_role;
GRANT SELECT(account_id,id,service_id,requester_contact_id,requested_amount,reserved_amount,fulfilled_amount,currency,attributes,status)
  ON public.coverage_requests TO service_role;
GRANT SELECT(account_id,id,name) ON public.coverage_regions TO service_role;
GRANT SELECT(account_id,id,name) ON public.services TO service_role;
GRANT SELECT(account_id,id,status,published_revision_id) ON public.ai_agents TO service_role;
GRANT SELECT(account_id,agent_id,id,status,operational_mode,outreach_policy,max_tool_rounds) ON public.ai_agent_revisions TO service_role;
GRANT SELECT(account_id,agent_revision_id,tool_key,tool_version,permission) ON public.ai_agent_tool_grants TO service_role;
GRANT SELECT(account_id,agent_revision_id,capability) ON public.ai_agent_revision_capabilities TO service_role;
GRANT SELECT(account_id,id,provider,status,archived_at,session_id) ON public.whatsapp_connections TO service_role;
GRANT SELECT(account_id,id) ON public.contacts TO service_role;
GRANT SELECT(account_id,service_id,currency,provider_contact_id,attributes,status,created_at) ON public.coverage_offers TO service_role;
COMMIT;
