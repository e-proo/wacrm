DO $verify$
BEGIN
 IF (SELECT count(*) FROM pg_temp.sof109_bench_samples)<>192
    OR (SELECT count(*) FROM pg_temp.sof109_bench_reference)<>4
    OR EXISTS(SELECT 1 FROM pg_temp.sof109_bench_samples GROUP BY variant,operation HAVING count(*)<>24)
    OR EXISTS(SELECT 1 FROM pg_temp.sof109_bench_samples GROUP BY operation HAVING min(payload_bytes)<>max(payload_bytes)) THEN
   RAISE EXCEPTION 'SOF109 benchmark sample or payload parity mismatch';
 END IF;
END
$verify$;
SELECT variant,operation,count(*) AS samples,
 round(percentile_cont(0.5) WITHIN GROUP(ORDER BY elapsed_ms)::numeric,3) AS p50_ms,
 round(percentile_cont(0.95) WITHIN GROUP(ORDER BY elapsed_ms)::numeric,3) AS p95_ms,
 min(payload_bytes) AS payload_bytes
FROM pg_temp.sof109_bench_samples
GROUP BY variant,operation ORDER BY operation,variant;
ROLLBACK;
