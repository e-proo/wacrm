// Run from the checkout with @electric-sql/pglite installed in a scratch project:
// node plans/outbound-policy/task-text-owner-confirmation-smoke.mjs /absolute/path/to/pglite/dist/index.js
// Disposable Postgres WASM, production queued-review SQL, fixture consent ledger.
// No network, hosted data, worker, or provider.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const { PGlite } = await import(pathToFileURL(process.argv[2]).href)
const db = new PGlite()
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const [a, owner, t, contact, cv, conn, channel, member, outsider] = Array.from({length:9}, (_,i) => id(i+1))
const migrations = new URL('../../supabase/migrations/', import.meta.url)
const queued = (await readdir(migrations)).find(file => file.endsWith('_queued_task_owner_review.sql'))
const policy = 'a'.repeat(64), preview = 'b'.repeat(64), text = 'c'.repeat(64)
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA wacrm_internal;
    GRANT USAGE ON SCHEMA wacrm_internal TO service_role;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.accounts(id uuid PRIMARY KEY);
    CREATE TABLE public.profiles (account_id uuid,user_id uuid,account_role text);
    CREATE TABLE public.ai_agent_tasks(
      id uuid PRIMARY KEY,account_id uuid,updated_at timestamptz,status text,task_type text,task_type_version int,
      trigger_type text,trigger_ref text,channel text,objective text,task_context jsonb,target_policy jsonb,
      budget_policy jsonb,agent_id uuid,agent_revision_id uuid,max_targets int,max_attempts_per_target int,scheduled_at timestamptz
    );
    CREATE TABLE public.contacts(id uuid PRIMARY KEY,account_id uuid);
    CREATE TABLE public.conversations(id uuid PRIMARY KEY,account_id uuid,contact_id uuid);
    CREATE TABLE public.whatsapp_connections(id uuid PRIMARY KEY,account_id uuid);
    CREATE TABLE public.whatsapp_openwa_policy_versions(digest text,is_current bool);
    CREATE TABLE public.fixture_consent(current_revision bigint, reason text);
    CREATE FUNCTION public.agent_task_recipient_consent_status(uuid,uuid,uuid,uuid,uuid,bytea)
      RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('revision',current_revision,'reason',reason) FROM public.fixture_consent
      $$;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
    INSERT INTO auth.users VALUES ('${owner}'),('${outsider}');
    INSERT INTO public.accounts VALUES ('${a}');
    INSERT INTO public.profiles VALUES ('${a}','${owner}','owner'),('${a}','${outsider}','viewer');
    INSERT INTO public.ai_agent_tasks(id,account_id,updated_at,status,task_type,task_type_version,trigger_type,
      channel,target_policy,max_targets,max_attempts_per_target)
      VALUES ('${t}','${a}',now(),'queued','coverage.sourcing',2,'manual','whatsapp',
        jsonb_build_object('whatsappConnectionId','${conn}'::text,'selectedContactIds',jsonb_build_array('${contact}'::text)),1,1);
    INSERT INTO public.contacts VALUES ('${contact}','${a}');
    INSERT INTO public.conversations VALUES ('${cv}','${a}','${contact}');
    INSERT INTO public.whatsapp_connections VALUES ('${conn}','${a}');
    INSERT INTO public.whatsapp_openwa_policy_versions VALUES ('${policy}',true);
    INSERT INTO public.fixture_consent VALUES (1,'recipient_consent_evidence_current');
  `)
  await db.exec(await readFile(new URL(queued,migrations),'utf8'))
  await db.exec(await readFile(new URL('./task-text-owner-confirmation-candidate.sql',import.meta.url),'utf8'))
  const query = 'SELECT public.record_bounded_task_text_review_v1(' +
    Array.from({length:14}, (_,i) => '$'+(i+1)).join(',') + ') AS result'
  await db.exec('SET ROLE service_role')
  const { rows:[{scope}] } = await db.query('SELECT public.review_queued_agent_task_v1($1,$2,$3,NULL) AS scope',[a,owner,t])
  const args = [a,owner,t,scope.scopeDigest,preview,text,contact,cv,conn,channel,member,
    new Uint8Array(32).fill(0xab),policy,1]
  const record = async (overrides={}) => {
    const {rows:[{result}]} = await db.query(query,args.map((val,i) => overrides[i] ?? val))
    return result
  }
  const first = await record()
  assert.equal(first.recorded,true)
  assert.equal(first.sendAuthorized,false)
  assert.equal(Date.parse(first.expiresAt)-Date.parse(first.recordedAt),15*60*1000)
  assert.deepEqual(await record(),first)
  assert.equal((await record({5:'d'.repeat(64)})).code,'review_changed')
  assert.equal((await record({1:outsider})).code,'review_changed')
  assert.equal((await record({7:outsider})).code,'review_changed')
  assert.equal((await record({13:2})).code,'recipient_consent_changed')
  assert.equal((await record({12:'e'.repeat(64)})).code,'policy_changed')
  await assert.rejects(db.exec('UPDATE wacrm_internal.bounded_task_text_reviews_v1 SET text_digest=text_digest'), /permission denied/)
  await db.exec("RESET ROLE; UPDATE public.fixture_consent SET reason='recipient_consent_revoked'; SET ROLE service_role")
  assert.equal((await record()).code,'recipient_consent_changed')
  await db.exec(`RESET ROLE; UPDATE public.fixture_consent SET reason='recipient_consent_evidence_current';
    UPDATE wacrm_internal.bounded_task_text_reviews_v1
      SET recorded_at=now()-interval '16 minutes',expires_at=now()-interval '1 minute'; SET ROLE service_role`)
  assert.equal((await record()).code,'review_expired')
  const { rows:[{count}] } = await db.query('SELECT count(*)::int AS count FROM wacrm_internal.bounded_task_text_reviews_v1')
  assert.equal(count,1)
  await db.exec('RESET ROLE; SET ROLE authenticated')
  await assert.rejects(record(),/permission denied/)
  await db.exec("RESET ROLE; UPDATE ai_agent_tasks SET objective='changed'; SET ROLE service_role")
  assert.equal((await record()).code,'review_changed')
  console.log('PASS: same receipt, exact payload, actor and recipient binding, policy, revocation, expiry, stale task, role isolation')
} finally {
  await db.close()
}
