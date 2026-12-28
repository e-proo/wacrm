-- Run after the canonical 402-thread fixture, in its rollback transaction.
-- Actual RPC output parity is enforced by the existing measurement function.
SELECT current_setting('jit') AS initial_jit \gset
SELECT current_setting('plan_cache_mode') AS initial_plan_mode \gset
SELECT current_setting('server_version') AS server_version,
 current_setting('jit') AS jit, current_setting('jit_above_cost') AS jit_above_cost,
 current_setting('plan_cache_mode') AS plan_cache_mode;
SELECT c.relname,c.reltuples,c.relpages FROM pg_class c
 JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 AND c.relname IN ('inbox_threads','conversations','contacts','messages','inbox_message_memberships','whatsapp_channels')
 ORDER BY c.relname;
-- The ordinary auto cache may switch after the first five executions.
SELECT pg_temp.sof109_measure_rpc('fresh_auto',1,7,0);
SET LOCAL plan_cache_mode='force_custom_plan';
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('fresh_custom',2,2,0);
SET LOCAL plan_cache_mode='force_generic_plan';
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('fresh_generic',3,2,0);
SET LOCAL jit=off;
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('fresh_generic_no_jit',4,2,0);
SET LOCAL jit TO :'initial_jit';
-- Use instrumentation only for dedicated samples, never the ordinary benchmark.
\if :nested_plans
LOAD 'auto_explain';
SET LOCAL auto_explain.log_level='notice';
SET LOCAL auto_explain.log_analyze=on;
SET LOCAL auto_explain.log_buffers=on;
SET LOCAL auto_explain.log_timing=off;
SET LOCAL auto_explain.log_nested_statements=on;
SET LOCAL auto_explain.log_min_duration='5ms';
\echo SOF109_PLAN fresh_generic
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('instrumented_fresh_generic',5,1,0);
SET LOCAL auto_explain.log_min_duration=-1;
\endif
-- Diagnostic experiment: isolate row-source materialization in wrapper 250.
-- No release migration; compare complete JSON and restore the exact candidate.
\i :experiment_path
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('fresh_generic_materialized',6,2,0);
\i :candidate_path
\i :analyze_path
SELECT c.relname,c.reltuples,c.relpages FROM pg_class c
 JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 AND c.relname IN ('inbox_threads','conversations','contacts','messages','inbox_message_memberships','whatsapp_channels')
 ORDER BY c.relname;
SET LOCAL plan_cache_mode TO :'initial_plan_mode';
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('analyzed_auto',7,7,0);
SET LOCAL plan_cache_mode='force_generic_plan';
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('analyzed_generic',8,2,0);
\if :nested_plans
SET LOCAL auto_explain.log_min_duration='5ms';
\echo SOF109_PLAN analyzed_generic
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('instrumented_analyzed_generic',9,1,0);
SET LOCAL auto_explain.log_min_duration=-1;
\endif
\i :experiment_path
DISCARD PLANS;
SELECT pg_temp.sof109_measure_rpc('analyzed_generic_materialized',10,2,0);
\i :candidate_path
-- Per-call evidence, not p95: only a few observations per diagnostic scenario.
SELECT variant,phase,operation,elapsed_ms,payload_bytes
 FROM pg_temp.sof109_bench_samples ORDER BY phase,operation,ctid;
DO $verify$
BEGIN
 IF (SELECT count(*) FROM pg_temp.sof109_bench_reference)<>4
 OR (SELECT count(*) FROM pg_temp.sof109_bench_samples WHERE variant NOT LIKE 'instrumented_%')<>104
 OR EXISTS(SELECT 1 FROM pg_temp.sof109_bench_samples GROUP BY operation HAVING min(payload_bytes)<>max(payload_bytes)) THEN
  RAISE EXCEPTION 'SOF109 diagnostic sample or payload parity mismatch';
 END IF;
END
$verify$;
ROLLBACK;
