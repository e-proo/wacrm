-- Disposable fixture integrity only. No actual user identifiers or payload output.
SELECT md5(jsonb_build_object(
 'users',(SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM auth.users u),
 'profiles',(SELECT jsonb_agg(to_jsonb(p) ORDER BY user_id) FROM public.profiles p),
 'accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.accounts a),
 'contacts',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM public.contacts c),
 'conversations',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM public.conversations c),
 'messages',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM public.messages m),
 'run_events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.ai_agent_run_events e)
)::text);
