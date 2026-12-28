-- Read-only observation for pinned TEST pqirsnfupofhulmewakq.
-- Do not use an unknown project. No ANALYZE, vacuum, settings, stats reset or DML.
-- Catalog estimates and counters are approximate; a null last_analyze timestamp
-- is not proof of stale statistics (counters can reset).
WITH relations AS (
  SELECT s.relname,c.reltuples::bigint AS estimated_rows,c.relpages,
    s.n_live_tup,s.n_mod_since_analyze,s.last_analyze,s.last_autoanalyze,
    s.analyze_count,s.autoanalyze_count,c.reloptions
  FROM pg_stat_user_tables s JOIN pg_class c ON c.oid=s.relid
  WHERE s.schemaname='public' AND s.relname IN (
    'inbox_threads','conversations','contacts','profiles','messages',
    'inbox_message_memberships','inbox_legacy_unread','whatsapp_channels',
    'whatsapp_connections','whatsapp_channel_memberships','contact_tags','tags')
)
SELECT jsonb_build_object(
  'observed_at',now(),'server_version',current_setting('server_version'),
  'autovacuum',current_setting('autovacuum'),'track_counts',current_setting('track_counts'),
  'default_analyze_threshold',current_setting('autovacuum_analyze_threshold'),
  'default_analyze_scale_factor',current_setting('autovacuum_analyze_scale_factor'),
  'database_stats_reset',(SELECT stats_reset FROM pg_stat_database WHERE datname=current_database()),
  'relation_count',(SELECT count(*) FROM relations),
  'relations',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY relname),'[]'::jsonb) FROM relations r),
  'observation_only',true
) AS inbox_statistics_observation;
