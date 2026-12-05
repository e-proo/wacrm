-- SOF-94 scope-negative smoke. Read-only with respect to CRM data.
DO $smoke$
DECLARE
  v_failed boolean;
  v_count bigint;
BEGIN
  v_failed := false;
  BEGIN
    PERFORM public.inbox_open_thread_for_recipient(
      '8ed95309-96cd-4347-b725-bd8c5039ed4f'::uuid,
      '6c25f761-c32a-4a53-b373-22d701f718fd'::uuid,
      NULL,
      '+19995550124',
      'SOF-94 scope negative smoke',
      '287a1424-e425-4632-b00a-014ba2f92146'::uuid,
      gen_random_uuid(),
      gen_random_uuid()
    );
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'INBOX_RECIPIENT_MEMBERSHIP_SCOPE' THEN RAISE; END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'SOF94_SCOPE_MEMBERSHIP_NOT_REJECTED'; END IF;

  v_failed := false;
  BEGIN
    PERFORM public.inbox_open_thread_for_recipient(
      '8ed95309-96cd-4347-b725-bd8c5039ed4f'::uuid,
      gen_random_uuid(),
      NULL,
      '+19995550124',
      'SOF-94 scope negative smoke',
      '287a1424-e425-4632-b00a-014ba2f92146'::uuid,
      '10443991-b534-495d-8465-1d6d6e5ecec1'::uuid,
      'd5ffb187-6233-45d5-b2e8-8fdc8a29161d'::uuid
    );
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'INBOX_RECIPIENT_ACTOR' THEN RAISE; END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'SOF94_SCOPE_ACTOR_NOT_REJECTED'; END IF;

  SELECT count(*) INTO v_count
  FROM public.contacts
  WHERE account_id='8ed95309-96cd-4347-b725-bd8c5039ed4f'::uuid
    AND phone_normalized='19995550124';
  IF v_count <> 0 THEN RAISE EXCEPTION 'SOF94_SCOPE_NEGATIVE_ORPHAN_CONTACT'; END IF;

  RAISE NOTICE 'SOF94_SCOPE_NEGATIVE_SMOKE_OK';
END
$smoke$;
