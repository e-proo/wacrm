-- READ ONLY aggregate operator-review observation for pinned hosted TEST
-- pqirsnfupofhulmewakq. Not a proof of process quiescence, absence of external
-- effects, authorization to settle/retry, or proof of migration application.
-- No identifiers, message bodies, provider identifiers, tokens or payloads returned.
WITH held AS MATERIALIZED (
  SELECT r.id,r.account_id,r.conversation_id,r.outbound_message_id,r.run_mode,r.task_id,
    r.status,r.attempt_count,r.started_at,
    CASE WHEN r.run_mode='inbound' AND r.task_id IS NULL THEN 'legacy_inbound'
         WHEN r.run_mode='inbound' THEN 'task_reply'
         WHEN r.run_mode='outbound' THEN 'task_outbound'
         ELSE 'simulation' END AS run_class
  FROM public.ai_agent_runs r
  WHERE (r.status IN ('claimed','running') AND (r.lease_expires_at IS NULL OR r.lease_expires_at<=now()))
     OR (r.status='queued' AND r.attempt_count>0)
), facts AS (
  SELECT h.run_class,h.status,h.started_at IS NOT NULL AS started_marker,
    EXISTS(SELECT 1 FROM public.ai_agent_run_events e WHERE e.account_id=h.account_id AND e.run_id=h.id AND e.event_type NOT IN ('created','claimed')) AS other_run_audit,
    EXISTS(SELECT 1 FROM public.ai_agent_tool_call_attempts t WHERE t.account_id=h.account_id AND t.run_id=h.id) AS tool_attempt,
    EXISTS(SELECT 1 FROM public.ai_agent_business_outcome_links o WHERE o.account_id=h.account_id AND o.run_id=h.id) AS outcome_link,
    EXISTS(SELECT 1 FROM public.ai_runtime_budget_reservations b WHERE b.account_id=h.account_id AND b.run_id=h.id) AS budget_row,
    EXISTS(SELECT 1 FROM public.ai_agent_circuit_events c WHERE c.account_id=h.account_id AND c.run_id=h.id) AS circuit_event,
    EXISTS(SELECT 1 FROM public.ai_agent_task_outbound_messages m WHERE m.account_id=h.account_id AND m.run_id=h.id) AS outbound_reservation,
    EXISTS(SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id=m.conversation_id AND c.account_id=h.account_id
      WHERE m.conversation_id=h.conversation_id AND (m.ai_agent_run_id=h.id OR m.id=h.outbound_message_id)) AS local_message,
    EXISTS(SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id=m.conversation_id AND c.account_id=h.account_id
      WHERE m.conversation_id=h.conversation_id AND (m.ai_agent_run_id=h.id OR m.id=h.outbound_message_id)
        AND (m.provider_message_id IS NOT NULL OR m.message_id IS NOT NULL)) AS provider_identifier,
    EXISTS(SELECT 1 FROM public.business_event_outbox e WHERE e.account_id=h.account_id AND e.correlation_id=h.id::text) AS correlated_event
  FROM held h
), groups AS (
  SELECT run_class,status,count(*) AS runs,
    count(*) FILTER (WHERE started_marker) AS started_marker,
    count(*) FILTER (WHERE other_run_audit) AS other_run_audit,
    count(*) FILTER (WHERE tool_attempt) AS tool_attempt,
    count(*) FILTER (WHERE outcome_link) AS outcome_link,
    count(*) FILTER (WHERE budget_row) AS budget_row,
    count(*) FILTER (WHERE circuit_event) AS circuit_event,
    count(*) FILTER (WHERE outbound_reservation) AS outbound_reservation,
    count(*) FILTER (WHERE local_message) AS local_message,
    count(*) FILTER (WHERE provider_identifier) AS provider_identifier,
    count(*) FILTER (WHERE correlated_event) AS correlated_event,
    count(*) FILTER (WHERE NOT (started_marker OR other_run_audit OR tool_attempt OR outcome_link
      OR budget_row OR circuit_event OR outbound_reservation OR local_message OR provider_identifier OR correlated_event))
      AS no_local_effect_evidence_observed
  FROM facts GROUP BY run_class,status
), transport AS (
  SELECT status,count(*) AS rows,
    count(*) FILTER (WHERE lease_expires_at IS NOT NULL AND lease_expires_at<=now()) AS expired_leases
  FROM public.ai_agent_task_outbound_messages
  WHERE status IN ('reserved','sending','requires_reconciliation') GROUP BY status
), budget AS (
  SELECT count(*) AS rows,count(*) FILTER (WHERE expires_at>now()) AS active_rows,
    count(*) FILTER (WHERE expires_at<=now()) AS expired_rows FROM public.ai_runtime_budget_reservations
)
SELECT jsonb_build_object(
  'observed_at',now(),
  'held_runs',(SELECT count(*) FROM held),
  'groups',(SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY run_class,status),'[]'::jsonb) FROM groups g),
  'unsettled_transport',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY status),'[]'::jsonb) FROM transport t),
  'budget',(SELECT to_jsonb(b) FROM budget b),
  'observation_not_replay_authority',true
) AS recovery_evidence_observation;
