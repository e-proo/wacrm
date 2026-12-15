DO $verify$
BEGIN
 IF (SELECT count(*) FROM pg_temp.sof109_bench_samples)<>384
    OR (SELECT count(*) FROM pg_temp.sof109_bench_reference)<>4
    OR (SELECT count(DISTINCT (variant,phase,operation)) FROM pg_temp.sof109_bench_samples)<>32
    OR EXISTS(SELECT 1 FROM pg_temp.sof109_bench_samples GROUP BY variant,phase,operation HAVING count(*)<>12)
    OR EXISTS(SELECT 1 FROM pg_temp.sof109_bench_samples GROUP BY variant,operation HAVING count(*)<>48)
    OR EXISTS(SELECT 1 FROM pg_temp.sof109_bench_samples GROUP BY operation HAVING min(payload_bytes)<>max(payload_bytes)) THEN
   RAISE EXCEPTION 'SOF109 benchmark sample or payload parity mismatch';
 END IF;
END
$verify$;
WITH phases AS (
 SELECT variant,operation,phase,percentile_cont(0.95) WITHIN GROUP(ORDER BY elapsed_ms)::numeric AS phase_p95
 FROM pg_temp.sof109_bench_samples GROUP BY variant,operation,phase
), ranges AS (
 SELECT variant,operation,min(phase_p95) AS low,max(phase_p95) AS high FROM phases GROUP BY variant,operation
), totals AS (
 SELECT variant,operation,count(*) AS samples,
  round(percentile_cont(0.5) WITHIN GROUP(ORDER BY elapsed_ms)::numeric,3) AS p50_ms,
  round(percentile_cont(0.95) WITHIN GROUP(ORDER BY elapsed_ms)::numeric,3) AS p95_ms,
  min(payload_bytes) AS payload_bytes
 FROM pg_temp.sof109_bench_samples GROUP BY variant,operation
)
SELECT c.extra_threads+2 AS threads,t.variant,t.operation,t.samples,t.p50_ms,t.p95_ms,t.payload_bytes,
 round(r.low,3) AS phase_p95_min_ms,round(r.high,3) AS phase_p95_max_ms
FROM totals t JOIN ranges r USING(variant,operation) CROSS JOIN pg_temp.sof109_bench_context c
ORDER BY t.operation,t.variant;
ROLLBACK;
