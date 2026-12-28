import { describe, expect, it, vi } from 'vitest'
import { OpenWAClient, redactOpenWAValue, validateOpenWABaseUrl, validateOpenWAWebhookUrl } from './client'
import { WhatsAppTransportError } from '../types'

function response(status: number, body?: unknown): Response {
  return new Response(body === undefined ? undefined : JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  })
}

describe('OpenWA upstream REST contract', () => {
  it('requires HTTPS and rejects private hosts unless expressly allowlisted', () => {
    expect(() => validateOpenWABaseUrl('http://openwa.example.com')).toThrow(WhatsAppTransportError)
    expect(() => validateOpenWABaseUrl('https://127.0.0.1:2785')).toThrow(WhatsAppTransportError)
    expect(() => validateOpenWABaseUrl('https://192.168.1.10')).toThrow(WhatsAppTransportError)
    expect(validateOpenWABaseUrl('https://10.0.0.5:8443', ['10.0.0.5']).origin).toBe('https://10.0.0.5:8443')
    expect(validateOpenWABaseUrl('https://example.ngrok-free.app').origin).toBe('https://example.ngrok-free.app')
  })

  it('requires the exact HTTPS WACRM webhook URL', () => {
    expect(validateOpenWAWebhookUrl('https://wacrm.example.com/api/whatsapp/openwa/webhook').pathname)
      .toBe('/api/whatsapp/openwa/webhook')
    expect(() => validateOpenWAWebhookUrl('http://wacrm.example.com/api/whatsapp/openwa/webhook')).toThrow()
    expect(() => validateOpenWAWebhookUrl('https://wacrm.example.com/wrong')).toThrow()
  })

  it('identifies a failed gateway webhook list request without exposing secrets', async () => {
    const client = new OpenWAClient({
      baseUrl: 'https://gateway.example.com', apiKey: 'do-not-leak',
      fetchImpl: vi.fn(async () => response(404, { code: 'UNKNOWN_ROUTE', details: 'secret-do-not-leak' })) as unknown as typeof fetch,
    })
    await expect(client.configureWebhook('s1', 'https://wacrm.example.com/api/whatsapp/openwa/webhook', 'secret-123456789012'))
      .rejects.toMatchObject({ code: 'invalid_request', message: 'OpenWA webhook list failed: OpenWA request rejected (404; code=UNKNOWN_ROUTE)' })
  })

  it('uses actual /api/sessions send-text contract with auth, quotedMessageId and idempotency', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect((args[0] as URL).pathname).toBe('/api/sessions/s1/messages/send-text')
      const headers = args[1]?.headers as Record<string, string>
      expect(headers.authorization).toBe('Bearer secret-key')
      expect(headers['x-api-key']).toBe('secret-key')
      expect(headers['x-correlation-id']).toBe('corr-1')
      expect(headers['idempotency-key']).toBe('idem-1')
      expect(JSON.parse(String(args[1]?.body))).toEqual({ chatId: '967700000000@c.us', text: 'hello', quotedMessageId: 'quoted-1' })
      return response(201, { messageId: 'msg-1', token: 'must-not-leak' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'secret-key', fetchImpl })
    const result = await client.sendText({ sessionId: 's1', to: '967700000000', text: 'hello', replyToProviderMessageId: 'quoted-1', idempotencyKey: 'idem-1' }, 'corr-1')
    expect(result.providerMessageId).toBe('msg-1')
    expect(result.raw?.token).toBe('[REDACTED]')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('sends a verified LID unchanged, never fabricating a phone JID', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect(JSON.parse(String(args[1]?.body))).toEqual({ chatId: '63256345444412@lid', text: 'safe reply' })
      return response(201, { messageId: 'lid-reply-1' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    expect((await client.sendText({ sessionId: 's', to: '63256345444412@lid', text: 'safe reply', idempotencyKey: 'lid-1' })).providerMessageId).toBe('lid-reply-1')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('uses the kind-specific media route and flat upstream DTO', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect((args[0] as URL).pathname).toBe('/api/sessions/s1/messages/send-document')
      expect((args[1]?.headers as Record<string,string>)['idempotency-key']).toBe('media-1')
      expect(JSON.parse(String(args[1]?.body))).toEqual({
        chatId: '967700000000@c.us',
        url: 'https://storage.example/invoice.pdf',
        caption: 'invoice', filename: 'invoice.pdf', quotedMessageId: 'reply-1',
      })
      return response(201, { messageId: 'ow-media-1', signedUrl: 'hidden' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    const result = await client.sendMedia({
      sessionId: 's1', to: '967700000000', kind: 'document',
      link: 'https://storage.example/invoice.pdf', caption: 'invoice', filename: 'invoice.pdf',
      replyToProviderMessageId: 'reply-1', idempotencyKey: 'media-1',
    }, 'media-1')
    expect(result.providerMessageId).toBe('ow-media-1')
    expect(result.raw?.signedUrl).toBe('[REDACTED]')
  })

  it('reports a bounded gateway video error code without exposing the response body', async () => {
    const fetchImpl = vi.fn(async () => response(400, {
      code: 'MEDIA_DOWNLOAD_FAILED', message: 'token=secret private media URL',
    })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.sendMedia({
      sessionId: 's1', to: '12345678901', kind: 'video',
      link: 'https://storage.example/video.mp4', idempotencyKey: 'video-1',
    })).rejects.toMatchObject({
      code: 'invalid_request',
      message: 'OpenWA request rejected (400; code=MEDIA_DOWNLOAD_FAILED)',
    })
  })

  it('treats an explicit gateway outcome-unknown code as ambiguous even with HTTP 400', async () => {
    const fetchImpl = vi.fn(async () => response(400, {
      code: 'IDEMPOTENCY_OUTCOME_UNKNOWN', message: 'token=secret',
    })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.sendMedia({
      sessionId: 's1', to: '12345678901', kind: 'video',
      link: 'https://storage.example/video.mp4', idempotencyKey: 'video-2',
    })).rejects.toMatchObject({ code: 'ambiguous_outcome' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('never surfaces an untrusted gateway error message or malformed code', async () => {
    const fetchImpl = vi.fn(async () => response(400, {
      code: 'token=super-private', message: 'Authorization: Bearer sensitive',
    })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.sendMedia({
      sessionId: 's1', to: '12345678901', kind: 'image',
      link: 'https://storage.example/image.jpg', idempotencyKey: 'image-1',
    })).rejects.toMatchObject({ code: 'invalid_request', message: 'OpenWA request rejected (400)' })
  })

  it('downloads the original scoped message media by chat and message ID', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect((args[0] as URL).pathname).toBe('/api/sessions/s1/messages/123%40c.us/m-1/media')
      expect((args[1]?.headers as Record<string,string>).authorization).toBe('Bearer key')
      expect((args[1]?.headers as Record<string,string>)['x-api-key']).toBe('key')
      return new Response(new Uint8Array([1,2,3]), { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '3' } })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    const result = await client.downloadMedia('s1','m-1','123@c.us')
    expect(result.contentLength).toBe(3)
  })

  it('allows a 15-second archive download without the 10-second JSON timeout aborting it', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => new Promise<Response>((resolve, reject) => {
        args[1]?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        setTimeout(() => resolve(new Response(new Uint8Array([1, 2, 3]), {
          status: 200, headers: { 'content-type': 'video/mp4', 'content-length': '3' },
        })), 15_000)
      })) as unknown as typeof fetch
      const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
      const pending = client.downloadMedia('session', 'video-msg', '123@c.us')
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await pending).contentType).toBe('video/mp4')
    } finally {
      vi.useRealTimers()
    }
  })

  it('subscribes to the own-device message.sent echo', async () => {
    let registered: Array<{ id: string; url: string }> = []
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      if (args[1]?.method === 'GET') return response(200, registered)
      const body = JSON.parse(String(args[1]?.body))
      registered = [{ id: 'hook-1', url: body.url }]
      return response(201, { id: 'hook-1' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await client.configureWebhook('s', 'https://wacrm.example.com/api/whatsapp/openwa/webhook', '1234567890123456')
    const post = vi.mocked(fetchImpl).mock.calls.find((args) => args[1]?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body)).events).toContain('message.sent')
  })

  it('marks only a validated 1:1 chat as read via the OpenWA API', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect((args[0] as URL).pathname).toBe('/api/sessions/s/chats/read')
      expect(args[1]?.method).toBe('POST')
      expect(JSON.parse(String(args[1]?.body))).toEqual({ chatId: '12345678901@lid' })
      return response(200, { success: true })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await client.markChatRead('s', '12345678901@lid')
    await expect(client.markChatRead('s', '12345678901@g.us')).rejects.toMatchObject({ code: 'invalid_request' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('permits an OpenWA media send longer than 10s without losing its successful identity', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => new Promise<Response>((resolve, reject) => {
        args[1]?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        setTimeout(() => resolve(response(201, { messageId: 'native-video-1' })), 15_000)
      })) as unknown as typeof fetch
      const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
      const pending = client.sendMedia({ sessionId: 's', to: '12345678901', kind: 'video', link: 'https://storage.example/v.mp4', idempotencyKey: 'video-key' })
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await pending).providerMessageId).toBe('native-video-1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('never invents an idempotency lookup or resends after an ambiguous send', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.reconcileOutbound('s1','send-1')).rejects.toMatchObject({ code: 'ambiguous_outcome' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([
    ['ENOTFOUND', 'DNS lookup failed'],
    ['EAI_AGAIN', 'DNS lookup failed'],
    ['ECONNREFUSED', 'Connection refused'],
    ['ECONNRESET', 'Connection interrupted'],
    ['UND_ERR_CONNECT_TIMEOUT', 'Connection timed out'],
    ['CERT_HAS_EXPIRED', 'TLS verification failed'],
  ])('classifies safe nested network code %s without exposing private error details', async (code, label) => {
    const internal = Object.assign(new Error('private tunnel host and token=secret'), { code })
    const outer = Object.assign(new TypeError('fetch failed'), { cause: internal })
    const fetchImpl = vi.fn(async () => { throw outer }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.request('/api/sessions')).rejects.toMatchObject({
      code: 'retryable_provider_failure',
      message: `OpenWA network request failed (${label})`,
    })
    await expect(client.createSession({ name: 'test-1' })).rejects.toMatchObject({
      code: 'ambiguous_outcome',
      message: `OpenWA network request failed (${label}); outcome requires reconciliation`,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('classifies gateway start POST network errors as ambiguous, not a confirmed failed session', async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('private hostname'), { code: 'ENOTFOUND' }),
      })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.startSession('s1')).rejects.toMatchObject({
      code: 'ambiguous_outcome',
      message: 'OpenWA network request failed (DNS lookup failed); outcome requires reconciliation',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('creates named sessions, starts them, fetches real PNG QR and logs out on actual routes', async () => {
    const png = 'data:image/png;base64,aGVsbG8='
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      const path = (args[0] as URL).pathname
      if (path === '/api/sessions' && args[1]?.method === 'POST') {
        expect(JSON.parse(String(args[1]?.body))).toEqual({ name: 'wacrm-test-session' })
        return response(201, { id: 's1', name: 'wacrm-test-session', status: 'created' })
      }
      if (path === '/api/sessions/s1/start') return response(200, { id: 's1', status: 'initializing' })
      if (path === '/api/sessions/s1') return response(200, { id: 's1', status: 'ready', phone: '967700000000' })
      if (path === '/api/sessions/s1/qr') return response(200, { qrCode: png, status: 'qr_ready' })
      if (path === '/api/sessions/s1/logout') {
        expect(args[1]?.method).toBe('POST')
        return response(200, { message: 'logged out' })
      }
      return response(404)
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    expect(await client.createSession({ name: 'wacrm-test-session' })).toMatchObject({ sessionId: 's1', status: 'created' })
    expect(await client.startSession('s1')).toMatchObject({ status: 'initializing' })
    expect(await client.getSessionStatus('s1')).toMatchObject({ status: 'ready', phoneIdentity: '967700000000' })
    await expect(client.getSessionQr('s1')).resolves.toEqual({ qr: png })
    expect(await client.reconnectSession('s1')).toMatchObject({ status: 'initializing' })
    await expect(client.logoutSession('s1')).resolves.toBeUndefined()
  })

  it('allows gateway session creation to exceed the 10-second JSON default without a second POST', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => new Promise<Response>((resolve, reject) => {
        args[1]?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        setTimeout(() => resolve(response(201, { id: 'slow-session', status: 'created' })), 15_000)
      })) as unknown as typeof fetch
      const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
      const pending = client.createSession({ name: 'wacrm-deterministic-name' })
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await pending).sessionId).toBe('slow-session')
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a timed-out create ambiguous and never retries it', async () => {
    const fetchImpl = vi.fn((...args: Parameters<typeof fetch>) => new Promise<Response>((_resolve, reject) => {
      args[1]?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', timeoutMs: 5, fetchImpl })
    await expect(client.createSession({ name: 'wacrm-single-attempt' })).rejects.toMatchObject({ code: 'ambiguous_outcome' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid/missing QR material and missing session identity', async () => {
    const qrClient = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl: vi.fn(async () => response(200, { qr: 'text-only' })) as unknown as typeof fetch })
    await expect(qrClient.getSessionQr('s1')).rejects.toMatchObject({ code: 'retryable_provider_failure' })
    const idClient = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl: vi.fn(async () => response(201, { status: 'created' })) as unknown as typeof fetch })
    await expect(idClient.createSession({ name: 'abc' })).rejects.toMatchObject({ code: 'ambiguous_outcome' })
  })

  it('maps authentication and rate limit failures', async () => {
    for (const [status, code] of [[401,'authentication_or_configuration'],[429,'rate_limited']] as const) {
      const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl: vi.fn(async () => response(status)) as unknown as typeof fetch })
      await expect(client.request('/api/health')).rejects.toMatchObject({ code })
    }
  })

  it('keeps timeouts ambiguous for send but retryable for media download', async () => {
    const fetchImpl = vi.fn((...args: Parameters<typeof fetch>) => new Promise<Response>((_resolve,reject) => {
      args[1]?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', timeoutMs: 5, fetchImpl })
    await expect(client.sendMedia({ sessionId: 's1', to: '123', kind: 'image', link: 'https://storage.example/a.jpg', idempotencyKey: 'k' })).rejects.toMatchObject({ code: 'ambiguous_outcome' })
    await expect(client.downloadMedia('s1','m1','123@c.us')).rejects.toMatchObject({ code: 'retryable_provider_failure' })
  })

  it('rejects malformed JSON, invalid recipients and missing provider message IDs', async () => {
    const malformed = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl: vi.fn(async () => new Response('{broken', { status: 200 })) as unknown as typeof fetch })
    await expect(malformed.request('/api/health')).rejects.toMatchObject({ code: 'retryable_provider_failure' })
    const missingId = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl: vi.fn(async () => response(201, { ok: true })) as unknown as typeof fetch })
    await expect(missingId.sendText({ sessionId: 's1', to: '123', text: 'x' })).rejects.toMatchObject({ code: 'ambiguous_outcome' })
    await expect(missingId.sendText({ sessionId: 's1', to: 'bad@@', text: 'x' })).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('treats 409 and 5xx send responses as ambiguous rather than retryable', async () => {
    for (const status of [409, 500, 503]) {
      const client = new OpenWAClient({
        baseUrl: 'https://openwa.example.com', apiKey: 'key',
        fetchImpl: vi.fn(async () => response(status, { code: 'IDEMPOTENCY_OUTCOME_UNKNOWN' })) as unknown as typeof fetch,
      })
      await expect(client.sendText({ sessionId: 's1', to: '123', text: 'hi', idempotencyKey: 'stable-key' }))
        .rejects.toMatchObject({ code: 'ambiguous_outcome' })
    }
  })

  it('registers or updates one signed webhook using upstream endpoints', async () => {
    const calls: Array<{ path: string; method?: string; body?: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      const path = (args[0] as URL).pathname
      const method = args[1]?.method
      const body = args[1]?.body ? JSON.parse(String(args[1]?.body)) : undefined
      calls.push({ path, method, body })
      if (method === 'GET') return response(200, [{ id: 'hook-1', url: 'https://wacrm.example.com/api/whatsapp/openwa/webhook' }])
      return response(200, { id: 'hook-1' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await client.configureWebhook('s1', 'https://wacrm.example.com/api/whatsapp/openwa/webhook', '1234567890123456')
    expect(calls[0].path).toBe('/api/sessions/s1/webhooks')
    expect(calls[1].path).toBe('/api/sessions/s1/webhooks/hook-1')
    expect(calls[1].method).toBe('PUT')
    expect(calls[1].body).toMatchObject({ secret: '1234567890123456', active: true })
    await expect(client.configureWebhook('s1', 'https://other.example.com/unsafe', '1234567890123456'))
      .rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('updates one existing WACRM webhook even when the public callback URL has changed', async () => {
    const old = 'https://old.example.com/api/whatsapp/openwa/webhook'
    const next = 'https://new.example.com/api/whatsapp/openwa/webhook'
    const calls: Array<{ method?: string; path: string }> = []
    let stored = old
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      const path = (args[0] as URL).pathname
      const method = args[1]?.method
      calls.push({ path, method })
      if (method === 'GET') return response(200, [
        { id: 'owned-webhook', url: stored }, { id: 'other', url: 'https://another.example.com/hooks' },
      ])
      if (method === 'PUT') {
        stored = JSON.parse(String(args[1]?.body)).url
        return response(200, { id: 'owned-webhook' })
      }
      throw new Error('must not create a duplicate webhook')
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://gateway.example.com', apiKey: 'key', fetchImpl })
    await client.configureWebhook('session-1', next, '1234567890123456', undefined, { expectedCurrentUrl: old, requireExactCurrent: true })
    expect(calls.map(({ method }) => method)).toEqual(['GET', 'PUT', 'GET'])
    expect(calls[1].path).toBe('/api/sessions/session-1/webhooks/owned-webhook')
  })
  it.each([null, 'https://unexpected.example.com/api/whatsapp/openwa/webhook'])(
    'does not change the existing callback when the expected URL is %s',
    async (expectedCurrentUrl) => {
      const fetchImpl = vi.fn(async () => response(200, [
        { id: 'existing-hook', url: 'https://old.example.com/api/whatsapp/openwa/webhook' },
      ]))
      const client = new OpenWAClient({ baseUrl: 'https://gateway.example.com', apiKey: 'key', fetchImpl })
      await expect(client.configureWebhook('session-1', 'https://new.example.com/api/whatsapp/openwa/webhook',
        '1234567890123456', undefined, { expectedCurrentUrl })).rejects.toMatchObject({ code: 'connection_restricted' })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    [],
    [{ id: 'h1', url: 'https://someone-else.example.com/api/whatsapp/openwa/webhook' }],
  ])('does not write after the reviewed provider state changes: %j', async (...webhooks) => {
    const fetchImpl = vi.fn(async () => response(200, webhooks))
    const client = new OpenWAClient({ baseUrl: 'https://gateway.example.com', apiKey: 'key', fetchImpl })
    await expect(client.configureWebhook('s1',
      'https://new-tunnel.trycloudflare.com/api/whatsapp/openwa/webhook', '1234567890123456', undefined, {
        expectedCurrentUrl: 'https://reviewed.example.com/api/whatsapp/openwa/webhook', requireExactCurrent: true,
      })).rejects.toMatchObject({ code: 'connection_restricted' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('refuses to guess which WACRM webhook owns a session when duplicates exist', async () => {
    const fetchImpl = vi.fn(async () => response(200, [
      { id: 'one', url: 'https://old.example.com/api/whatsapp/openwa/webhook' },
      { id: 'two', url: 'https://new.example.com/api/whatsapp/openwa/webhook' },
    ])) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://gateway.example.com', apiKey: 'key', fetchImpl })
    await expect(client.configureWebhook('session-1', 'https://new.example.com/api/whatsapp/openwa/webhook', '1234567890123456'))
      .rejects.toMatchObject({ code: 'connection_restricted' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it('never reports success if the gateway did not persist the new webhook URL', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      if (args[1]?.method === 'GET') return response(200, [{ id: 'one', url: 'https://old.example.com/api/whatsapp/openwa/webhook' }])
      return response(200, { id: 'one' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://gateway.example.com', apiKey: 'key', fetchImpl })
    await expect(client.configureWebhook('session-1', 'https://new.example.com/api/whatsapp/openwa/webhook', '1234567890123456'))
      .rejects.toMatchObject({ code: 'connection_restricted' })
  })
  it('recursively redacts secrets and QR material', () => {
    expect(redactOpenWAValue({ apiKey: 'a', qr: 'c', signedUrl: 'd', nested: { webhook_secret: 'b', value: 1 } })).toEqual({
      apiKey: '[REDACTED]', qr: '[REDACTED]', signedUrl: '[REDACTED]', nested: { webhook_secret: '[REDACTED]', value: 1 },
    })
  })

  it('redacts native JIDs, provider chat IDs, session and instance identifiers from raw payloads', () => {
    expect(redactOpenWAValue({
      sessionId: 'session-secret', session_id: 'session-secret',
      instanceId: 'instance-secret', nativeJid: '123456789012345@lid',
      provider_chat_id: '123456789012345@lid', chatId: '123456789012345@lid', jid: '123456789012345@lid',
      safeStatus: 'ready',
    })).toEqual({
      sessionId: '[REDACTED]', session_id: '[REDACTED]',
      instanceId: '[REDACTED]', nativeJid: '[REDACTED]',
      provider_chat_id: '[REDACTED]', chatId: '[REDACTED]', jid: '[REDACTED]',
      safeStatus: 'ready',
    })
  })

  it('does not retain a gateway session identifier in the status raw payload', async () => {
    const client = new OpenWAClient({
      baseUrl: 'https://openwa.example.com', apiKey: 'key',
      fetchImpl: vi.fn(async () => response(200, { id: 'private-session-id', status: 'ready', phone: '15550000111' })) as unknown as typeof fetch,
    })
    const status = await client.getSessionStatus('private-session-id')
    expect(status.sessionId).toBe('private-session-id')
    expect(status.raw?.id).toBe('[REDACTED]')
    expect(JSON.stringify(status.raw)).not.toContain('private-session-id')
  })

  it('uses the deployed reverse-LID route and validates the exact phone response', async () => {
    const fetchImpl = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect((args[0] as URL).pathname).toBe('/api/sessions/session%2Fone/contacts/967700000001/lid')
      const headers = args[1]?.headers as Record<string, string>
      expect(headers.authorization).toBe('Bearer reverse-key')
      expect(headers['x-api-key']).toBe('reverse-key')
      return response(200, { number: '967700000001', lid: '123456789012345@lid' })
    }) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'reverse-key', fetchImpl })
    await expect(client.lookupContactLid('session/one', '967700000001'))
      .resolves.toEqual({ number: '967700000001', lid: '123456789012345@lid' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('preserves a null LID as a valid no-mapping result', async () => {
    const fetchImpl = vi.fn(async () => response(200, { number: '967700000001', lid: null })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl })
    await expect(client.lookupContactLid('session-1', '967700000001'))
      .resolves.toEqual({ number: '967700000001', lid: null })
  })

  it('rejects a mismatched phone or malformed native LID response', async () => {
    const mismatch = new OpenWAClient({
      baseUrl: 'https://openwa.example.com', apiKey: 'key',
      fetchImpl: vi.fn(async () => response(200, { number: '967700000002', lid: '123456789012345@lid' })) as unknown as typeof fetch,
    })
    await expect(mismatch.lookupContactLid('session-1', '967700000001'))
      .rejects.toMatchObject({ reason: 'invalid_response' })
    const malformed = new OpenWAClient({
      baseUrl: 'https://openwa.example.com', apiKey: 'key',
      fetchImpl: vi.fn(async () => response(200, { number: '967700000001', lid: '123456789012345@c.us' })) as unknown as typeof fetch,
    })
    await expect(malformed.lookupContactLid('session-1', '967700000001'))
      .rejects.toMatchObject({ reason: 'invalid_response' })
  })

  it.each([
    [404, 'unsupported_route'],
    [403, 'permission_denied'],
    [503, 'engine_unavailable'],
    [429, 'rate_limited'],
  ] as const)('classifies reverse lookup HTTP %i without exposing provider details', async (status, reason) => {
    const client = new OpenWAClient({
      baseUrl: 'https://openwa.example.com', apiKey: 'key',
      fetchImpl: vi.fn(async () => response(status, { code: 'SAFE_CODE', details: 'private-key-must-not-leak' })) as unknown as typeof fetch,
    })
    await expect(client.lookupContactLid('session-1', '967700000001'))
      .rejects.toMatchObject({ reason })
  })

  it('classifies an explicit gateway_not_ready response without exposing provider details', async () => {
    const client = new OpenWAClient({
      baseUrl: 'https://openwa.example.com', apiKey: 'private-api-key',
      fetchImpl: vi.fn(async () => response(503, {
        error: 'gateway_not_ready', details: 'private-api-key and native jid must not leak',
      })) as unknown as typeof fetch,
    })
    await expect(client.lookupContactLid('session-1', '967700000001'))
      .rejects.toMatchObject({
        reason: 'gateway_not_ready',
        message: 'OpenWA reverse identity lookup failed: gateway_not_ready',
      })
  })

  it('keeps a gateway_not_ready response ambiguous for a send', async () => {
    const client = new OpenWAClient({
      baseUrl: 'https://openwa.example.com', apiKey: 'key',
      fetchImpl: vi.fn(async () => response(503, { error: 'gateway_not_ready' })) as unknown as typeof fetch,
    })
    await expect(client.sendText({
      sessionId: 'session-1', to: '967700000001', text: 'hello', idempotencyKey: 'stable-key',
    })).rejects.toMatchObject({ code: 'ambiguous_outcome' })
  })

  it('classifies a read-only reverse lookup timeout separately from an ambiguous send', async () => {
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })) as unknown as typeof fetch
    const client = new OpenWAClient({ baseUrl: 'https://openwa.example.com', apiKey: 'key', fetchImpl, timeoutMs: 5 })
    await expect(client.lookupContactLid('session-1', '967700000001', 5))
      .rejects.toMatchObject({ reason: 'timeout' })
  })

})
