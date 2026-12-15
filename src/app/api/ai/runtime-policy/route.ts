import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAccountRuntimePolicy } from '@/lib/ai/runtime/runtime-policy'
import { parseRuntimePolicyPatch } from '@/lib/ai/runtime/runtime-policy-patch'
import { supabaseAdmin } from '@/lib/ai/admin-client'

export async function GET() {
  try {
    const ctx = await requireRole('admin')
    const limit = checkRateLimit(`admin:aiRuntimePolicyRead:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const policy = await loadAccountRuntimePolicy(ctx.supabase, ctx.accountId)
    return NextResponse.json({ policy })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const limit = checkRateLimit(`admin:aiRuntimePolicyWrite:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    let body: unknown
    try { body = await request.json() }
    catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
    const parsed = parseRuntimePolicyPatch(body)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    // Actor/account come only from the authenticated server context. The RPC
    // rechecks current membership and applies a partial update atomically.
    // It cannot change execution controls or overwrite a concurrent STOP.
    const { data, error } = await supabaseAdmin().rpc('update_account_runtime_settings_v1', {
      p_account_id: ctx.accountId,
      p_actor_id: ctx.userId,
      p_patch: parsed.patch,
      p_initial_multi_agent_enabled: process.env.MULTI_AGENT_ENABLED === 'true',
    })
    if (error) {
      if (error.code === '42501') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      if (error.code === '22023') return NextResponse.json({ error: 'Invalid runtime settings' }, { status: 400 })
      // Never log raw RPC payload/errors here.
      return NextResponse.json({ error: 'Runtime settings update failed' }, { status: 500 })
    }
    if (data !== true) return NextResponse.json({ error: 'Runtime settings update unconfirmed' }, { status: 500 })
    const policy = await loadAccountRuntimePolicy(ctx.supabase, ctx.accountId)
    return NextResponse.json({ policy })
  } catch (err) {
    return toErrorResponse(err)
  }
}
