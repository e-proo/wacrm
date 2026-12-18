# Replace only the temporary pinned harness cleanup. Consent evidence is
# deliberately retained until the already scheduled disposable DB reset.
# The upstream script's test assertions and concurrency participants are intact.
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ -n "${account:-}" ]]; then
    if ! psql_local -v fixture_policy="${policy_version:-}" -v previous_policy="${previous_policy_version:-}" <<'SQL' >/dev/null
BEGIN;
SELECT set_config('sof114.fixture_policy', :'fixture_policy', true),
       set_config('sof114.previous_policy', :'previous_policy', true);
DO $restore$
DECLARE fixture text:=current_setting('sof114.fixture_policy');
        previous text:=current_setting('sof114.previous_policy');
        expected_current_count bigint:=0;
        actual_current_count bigint;
BEGIN
  IF fixture NOT LIKE 'sof103-race-w07-%'
     OR NOT EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions
       WHERE version=fixture AND approval_ref='SOF103-race-rollback-only')
     OR (previous<>'' AND NOT EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions WHERE version=previous))
     OR EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions
        WHERE is_current AND version<>fixture AND version<>previous) THEN
    RAISE EXCEPTION 'Unexpected disposable race policy state';
  END IF;
  UPDATE public.whatsapp_openwa_policy_versions SET is_current=false
    WHERE version=fixture AND is_current;
  IF previous<>'' THEN
    expected_current_count:=1;
    UPDATE public.whatsapp_openwa_policy_versions SET is_current=true
      WHERE version=previous AND NOT is_current;
  END IF;
  SELECT count(*) INTO actual_current_count
    FROM public.whatsapp_openwa_policy_versions WHERE is_current;
  IF actual_current_count<>expected_current_count
     OR (previous<>'' AND NOT EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions
          WHERE version=previous AND is_current)) THEN
    RAISE EXCEPTION 'Disposable race previous policy was not restored';
  END IF;
END
$restore$;
COMMIT;
SQL
    then
      echo 'Disposable race policy restoration failed' >&2
      rc=1
    fi
    if [[ "$rc" = 0 ]]; then
      if ! printf '%s\n' "$account" "$account_b" "$owner" "$owner_b" "$viewer" "$policy_version" > "$SOF114_RACE_RECEIPT"; then
        rc=1
      else
        echo 'Disposable race evidence preserved; prior policy restored; reset receipt recorded'
      fi
    fi
  elif [[ "$rc" = 0 ]]; then
    echo 'Missing disposable race fixture identity' >&2
    rc=1
  fi
  rm -rf "$tmp"
  exit "$rc"
}
