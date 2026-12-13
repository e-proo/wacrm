-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- SOF-109: avoid expensive returned-effect evidence checks for receipts
-- that cannot satisfy the evidence function's own receipt-state predicates.
-- The MATERIALIZED eligibility boundary makes the cheap receipt filters run
-- before the multi-join evidence lookup. Exact evidence remains authoritative.
CREATE OR REPLACE FUNCTION public.openwa_claim_signed_intake_v2(p_canonical boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path=pg_catalog,public
AS $$
DECLARE
  candidate record;
BEGIN
  IF p_canonical IS NULL THEN
    RAISE EXCEPTION 'OPENWA_INTAKE_MODE_REQUIRED' USING ERRCODE='22023';
  END IF;

  IF p_canonical THEN
    FOR candidate IN
      WITH eligible AS MATERIALIZED (
        SELECT q.id,q.account_id,q.connection_id,q.received_at
        FROM public.whatsapp_webhook_event_receipts q
        WHERE q.provider='openwa'
          AND q.intake_state='review'
          AND q.intake_canonical_mode IS TRUE
          AND q.intake_reason IN ('processing_uncertain','lease_expired')
          AND q.processing_error IS NULL
          AND q.processed_at IS NULL
          AND q.processing_started_at IS NULL
          AND q.intake_claim_token IS NOT NULL
          AND q.processing_token = q.intake_claim_token
          AND q.processing_attempts = 1
          AND q.intake_ciphertext IS NOT NULL
          AND q.intake_recovered_at IS NULL
      ),
      recoverable AS MATERIALIZED (
        SELECT e.id,e.account_id,e.connection_id,e.received_at
        FROM eligible e
        WHERE public.openwa_returned_intake_evidence(e.id) IS NOT NULL
      )
      SELECT q.id,q.account_id,q.connection_id
      FROM recoverable r
      JOIN public.whatsapp_webhook_event_receipts q ON q.id=r.id
      WHERE q.provider='openwa'
        AND q.intake_state='review'
        AND q.intake_canonical_mode IS TRUE
        AND q.intake_reason IN ('processing_uncertain','lease_expired')
        AND q.processing_error IS NULL
        AND q.processed_at IS NULL
        AND q.processing_started_at IS NULL
        AND q.intake_claim_token IS NOT NULL
        AND q.processing_token = q.intake_claim_token
        AND q.processing_attempts = 1
        AND q.intake_ciphertext IS NOT NULL
        AND q.intake_recovered_at IS NULL
      ORDER BY r.received_at,r.id
      LIMIT 5
      FOR UPDATE OF q SKIP LOCKED
    LOOP
      PERFORM public.openwa_recover_returned_intake(
        candidate.account_id,candidate.connection_id,candidate.id
      );
    END LOOP;
  END IF;

  -- Retain the single existing FIFO, route-binding and stale-claim pipeline.
  -- A stale running claim swept into review can be reconciled next tick.
  RETURN public.openwa_claim_signed_intake(p_canonical);
END
$$;

REVOKE ALL ON FUNCTION public.openwa_claim_signed_intake_v2(boolean)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openwa_claim_signed_intake_v2(boolean)
  TO service_role;
