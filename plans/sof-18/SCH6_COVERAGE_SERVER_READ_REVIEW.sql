-- Review-only minimal additive ACL candidate, no deployment implied.
-- Measured against canonical clean replay of c6ec9a7d38ca715f42dbd8af2539e1184ad55f6c.
-- Exact new effective read access recorded by Actions run 49463440610.
-- No base migrations edited; no writes, browser grants, RLS changes, worker or provider activation.
BEGIN;
GRANT SELECT(admin_plane_enabled,daily_estimated_provider_cost_micros,daily_input_token_budget,daily_message_budget,daily_output_token_budget,max_runs_per_minute,native_tools_enabled,proposal_tools_enabled)
  ON public.ai_runtime_policies TO service_role;
GRANT SELECT(account_id,attributes,currency,fulfilled_amount,id,requested_amount,requester_contact_id,reserved_amount,service_id,status)
  ON public.coverage_requests TO service_role;
GRANT SELECT(account_id,id,name) ON public.coverage_regions TO service_role;
GRANT SELECT(account_id,id,name) ON public.services TO service_role;
GRANT SELECT(account_id,id,published_revision_id,status) ON public.ai_agents TO service_role;
GRANT SELECT(account_id,agent_id,id,max_tool_rounds,operational_mode,outreach_policy,status) ON public.ai_agent_revisions TO service_role;
GRANT SELECT(account_id,agent_revision_id,permission,tool_key,tool_version) ON public.ai_agent_tool_grants TO service_role;
GRANT SELECT(account_id,attributes,created_at,currency,provider_contact_id,service_id,status) ON public.coverage_offers TO service_role;
COMMIT;
