'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { useLocale } from 'next-intl'
import { Loader2, LogOut, Pause, Play, QrCode, RefreshCw, RotateCcw, Settings2, ShieldAlert, Trash2, Webhook } from 'lucide-react'
import { toast } from 'sonner'

import { useAuth } from '@/hooks/use-auth'
import { parseOpenWAApiResponse } from '@/lib/whatsapp/transport/openwa/browser-api-response'
import { useWhatsAppLabels } from './whatsapp-labels'
import { getWhatsAppAdminCopy, type OpenWAAdminView } from './whatsapp-admin-copy'
import { OpenWAPilotControls } from './openwa-pilot-controls'
import { OpenWAReconciliation } from './openwa-reconciliation'
import { OpenWAOutboundReviewHub } from './openwa-outbound-review-hub'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface OpenWAConnection {
  id: string
  display_name: string | null
  phone_identity: string | null
  status: string
  has_session: boolean
  engine: string | null
  gateway_base_url?: string | null
  webhook_url?: string | null
  guardrail?: { manual_paused: boolean; pilot_enabled: boolean }
  outbound_review?: { unreviewed_count: number; reviewed_uncertain_count: number }
  provider_metadata?: {
    onboarding_stage?: string
    onboarding_failure_code?: string
    onboarding_reconciliation_required?: boolean
  } | null
}

interface QrState { connectionId: string; value: string; expiresAt: string }
interface OpenWAApiPayload extends Record<string, unknown> {
  error?: string
  code?: string
  current_webhook_url?: string | null
  requested_webhook_url?: string
  reachable?: boolean
  stage?: string
  reconciliation_required?: boolean
  connections?: OpenWAConnection[]
  pilot?: { enforced: boolean; devMode: boolean; automaticallyEnforced?: boolean }
  gateway_settings?: { rotation_allowed: boolean; custom_webhook_allowed: boolean; configured_test_webhook_url?: string; reviewed_webhook_rotation?: boolean }
  connection?: { id: string }
  qr?: string
  expires_at?: string
  removed?: boolean
}

export function OpenWAConnections({
  view = 'sessions', requestedConnectionId, onNavigate,
}: {
  view?: OpenWAAdminView
  requestedConnectionId?: string | null
  onNavigate?: (view: 'pilot' | 'delivery', connectionId: string) => void
}) {
  const { canEditSettings } = useAuth()
  const w = useWhatsAppLabels()
  const locale = useLocale()
  const ar = locale.startsWith('ar')
  const dashboardCopy = getWhatsAppAdminCopy(locale).sessions
  const [connections, setConnections] = useState<OpenWAConnection[]>([])
  const [pilotEnforced, setPilotEnforced] = useState<boolean | null>(null)
  const [pilotDevMode, setPilotDevMode] = useState(false)
  const [gatewayRotationAllowed, setGatewayRotationAllowed] = useState(false)
  const [customWebhookAllowed, setCustomWebhookAllowed] = useState(false)
  const [testWebhookUrl, setTestWebhookUrl] = useState<string | null>(null)
  const [testWebhookRotation, setTestWebhookRotation] = useState(false)
  const [resyncWebhook, setResyncWebhook] = useState(false)
  const [selectedPilotId, setSelectedPilotId] = useState(requestedConnectionId ?? '')
  const pilotSectionRef = useRef<HTMLDivElement>(null)
  const reviewSectionRef = useRef<HTMLDivElement>(null)
  const [reviewExpanded, setReviewExpanded] = useState(false)
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(requestedConnectionId ?? null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [displayName, setDisplayName] = useState('WhatsApp Web')
  const [qr, setQr] = useState<QrState | null>(null)
  const [pendingRemoval, setPendingRemoval] = useState<OpenWAConnection | null>(null)
  const [editingConnection, setEditingConnection] = useState<OpenWAConnection | null>(null)
  const [editName, setEditName] = useState('')
  const [editBaseUrl, setEditBaseUrl] = useState('')
  const [editApiKey, setEditApiKey] = useState('')
  const [editWebhookUrl, setEditWebhookUrl] = useState('')

  useEffect(() => {
    if (!qr) return
    const expiresIn = Date.parse(qr.expiresAt) - Date.now()
    if (expiresIn <= 0) { setQr(null); return }
    const timer = setTimeout(() => setQr((current) => current?.value === qr.value ? null : current), expiresIn)
    return () => clearTimeout(timer)
  }, [qr])

  const load = useCallback(async () => {
    if (!canEditSettings) { setLoading(false); return }
    try {
      const response = await fetch('/api/whatsapp/connections/openwa', { cache: 'no-store' })
      const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
      if (!response.ok) throw new Error(data.error || w('loadOpenwa'))
      const available = data.connections ?? []
      setConnections(available)
      setSelectedReviewId(current => available.some(c => c.id === current) ? current : null)
      setSelectedPilotId((current) => available.some((c) => c.id === current) ? current
        : (available.find((c) => ['ready', 'connected'].includes(c.status))?.id ?? available[0]?.id ?? ''))
      setPilotEnforced(typeof data.pilot?.enforced === 'boolean' ? data.pilot.enforced : null)
      setPilotDevMode(data.pilot?.devMode === true)
      setGatewayRotationAllowed(data.gateway_settings?.rotation_allowed === true)
      setCustomWebhookAllowed(data.gateway_settings?.custom_webhook_allowed === true)
      setTestWebhookUrl(data.gateway_settings?.configured_test_webhook_url ?? null)
      setTestWebhookRotation(data.gateway_settings?.reviewed_webhook_rotation === true)
      setLoadError(null)
    } catch (error) {
      const reason = error instanceof Error ? error.message : w('loadOpenwa')
      setLoadError(reason)
      setPilotEnforced(null)
      setPilotDevMode(false)
      setGatewayRotationAllowed(false)
      setCustomWebhookAllowed(false)
      setTestWebhookUrl(null)
      setTestWebhookRotation(false)
      toast.error(reason)
    } finally {
      setLoading(false)
    }
  }, [canEditSettings])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!requestedConnectionId) return
    setSelectedPilotId(requestedConnectionId)
    setSelectedReviewId(requestedConnectionId)
    if (view === 'delivery') setReviewExpanded(true)
  }, [requestedConnectionId, view])

  function focusPilot(connectionId: string) {
    setSelectedPilotId(connectionId)
    if (onNavigate) onNavigate('pilot', connectionId)
    else pilotSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function focusReview(connectionId: string) {
    setSelectedReviewId(connectionId)
    setReviewExpanded(true)
    if (onNavigate) onNavigate('delivery', connectionId)
    else reviewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function openSessionSettings(connection: OpenWAConnection, resync = false) {
    setResyncWebhook(resync)
    setEditingConnection(connection)
    setEditName(connection.display_name || 'WhatsApp Web')
    setEditBaseUrl(connection.gateway_base_url || '')
    setEditWebhookUrl(connection.webhook_url || '')
    // Never retrieve or prefill decrypted API keys in the browser.
    setEditApiKey('')
  }

  async function checkEditedGateway() {
    if (!editingConnection || !gatewayRotationAllowed || !editBaseUrl.trim() || !editApiKey.trim()) {
      toast.error(w('required'))
      return
    }
    setBusy(`check_settings:${editingConnection.id}`)
    try {
      const response = await fetch('/api/whatsapp/connections/openwa/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: editBaseUrl.trim(), api_key: editApiKey.trim() }),
      })
      const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
      if (!response.ok || !data.reachable) throw new Error(data.error || w('gatewayCheckFailed'))
      // This verifies gateway reachability; save verifies the exact session identity.
      toast.success(w('gatewayCheckSuccess'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : w('gatewayCheckFailed'))
    } finally { setBusy(null) }
  }

  async function saveSessionSettings() {
    if (!editingConnection || busy !== null) return
    const name = editName.trim()
    const url = editBaseUrl.trim()
    const nameChanged = name !== (editingConnection.display_name || 'WhatsApp Web')
    const gatewayChanged = url !== (editingConnection.gateway_base_url || '') || editApiKey.trim().length > 0
    const webhookChanged = editWebhookUrl.trim() !== (editingConnection.webhook_url || '')
    const syncWebhook = customWebhookAllowed && (webhookChanged || resyncWebhook ||
      (!testWebhookRotation && gatewayChanged && editWebhookUrl.trim().length > 0))
    if (!name || name.length > 120) return toast.error(w('sessionNameRequired'))
    if (!nameChanged && !gatewayChanged && !syncWebhook) { setEditingConnection(null); setEditApiKey(''); return }
    if (webhookChanged && !customWebhookAllowed) return toast.error(w('sessionWebhookTestOnly'))
    if (syncWebhook && !editWebhookUrl.trim()) {
      return toast.error(ar ? 'أدخل عنوان Webhook الجديد أولًا.' : 'Enter the new webhook URL first.')
    }
    if (gatewayChanged) {
      if (!gatewayRotationAllowed) return toast.error(w('sessionGatewayTestOnly'))
      if (!editingConnection.has_session) return toast.error(w('sessionGatewayMissingId'))
      if (!url || !editApiKey.trim()) return toast.error(w('sessionGatewayKeyRequired'))
    }
    setBusy(`save_settings:${editingConnection.id}`)
    try {
      // Local gateway credentials and the provider's inbound webhook are two
      // independent configurations; do not claim sync until OpenWA confirms it.
      if (nameChanged || gatewayChanged) {
        const response = await fetch(`/api/whatsapp/connections/openwa/${editingConnection.id}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update_settings',
            ...(nameChanged ? { display_name: name } : {}),
            ...(gatewayChanged ? { base_url: url, api_key: editApiKey.trim() } : {}),
          }),
          cache: 'no-store',
        })
        const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
        if (!response.ok) throw new Error(data.error || w('actionFailed'))
      }
      if (syncWebhook) {
        const endpoint = `/api/whatsapp/connections/openwa/${editingConnection.id}`
        let reviewed: { expected_current_webhook_url?: string | null } = {}
        let target = editWebhookUrl.trim()
        if (testWebhookRotation) {
          const inspection = await fetch(endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'inspect_webhook', webhook_url: target }),
            cache: 'no-store',
          })
          const live = await parseOpenWAApiResponse<OpenWAApiPayload>(inspection)
          const current = live.current_webhook_url
          if (!inspection.ok || (typeof current !== 'string' && current !== null) || typeof live.requested_webhook_url !== 'string') {
            throw new Error(live.error || w('actionFailed'))
          }
          target = live.requested_webhook_url
          if (current && current !== target && !window.confirm(ar
            ? `تغيير استقبال هذه الجلسة في OpenWA؟\n\nالحالي: ${current}\nالجديد: ${target}\n\nسيتوقف الرابط القديم عن استقبال الردود لهذه الجلسة.`
            : `Move this OpenWA session’s webhook?\n\nCurrent: ${current}\nNew: ${target}\n\nThe old URL will stop receiving this session’s events.`)) {
            if (nameChanged || gatewayChanged) toast.success(ar ? 'حُفظت إعدادات الجلسة دون تغيير Webhook.' : 'Session settings saved without moving the webhook.')
            setEditingConnection(null)
            setEditApiKey('')
            await load()
            return
          }
          reviewed = { expected_current_webhook_url: current }
        }
        const response = await fetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'configure_webhook', webhook_url: target, ...reviewed }),
          cache: 'no-store',
        })
        const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
        if (!response.ok || data.synced !== true) {
          throw new Error(`${w('sessionWebhookSyncFailed')} ${data.error || w('actionFailed')}`)
        }
      }
      setEditingConnection(null)
      setEditApiKey('')
      if (gatewayChanged && !syncWebhook) toast.warning(w('sessionWebhookNotSynced'))
      else toast.success(w('sessionSettingsSaved'))
      await load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : w('actionFailed'))
      // Another step may already have saved; surface the actual DB state.
      await load()
    } finally { setBusy(null) }
  }

  async function checkGateway() {
    if (!baseUrl.trim() || !apiKey.trim()) return toast.error(w('required'))
    setBusy('check')
    try {
      const response = await fetch('/api/whatsapp/connections/openwa/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: baseUrl.trim(), api_key: apiKey.trim() }),
      })
      const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
      if (!response.ok || !data.reachable) throw new Error(data.error || w('gatewayCheckFailed'))
      toast.success(w('gatewayCheckSuccess'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : w('gatewayCheckFailed'))
    } finally {
      setBusy(null)
    }
  }

  async function createConnection() {
    if (!baseUrl.trim() || !apiKey.trim()) return toast.error(w('required'))
    setBusy('create')
    try {
      const response = await fetch('/api/whatsapp/connections/openwa', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: baseUrl.trim(), api_key: apiKey.trim(), display_name: displayName.trim() }),
      })
      const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
      if (!response.ok) {
        // Failure after POST /sessions may still leave an upstream session.
        // Do not invite the user to click "Create" blindly; reconcile first.
        const reason = data.error || w('createFailed')
        const stage = typeof data.stage === 'string' && /^[a-z_]{1,40}$/.test(data.stage) ? data.stage : 'unknown'
        const warning = data.reconciliation_required
          ? ' Check the existing OpenWA session list and gateway before attempting creation again.'
          : ''
        throw new Error(`${reason} (stage=${stage}).${warning}`)
      }
      setApiKey('')
      toast.success(w('created'))
      await load()
      if (data.connection?.id) await showQr(data.connection.id)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : w('createFailed'))
    } finally { setBusy(null) }
  }

  async function showQr(connectionId: string) {
    setBusy(`qr:${connectionId}`)
    try {
      // Session startup is asynchronous. QR reads are safe to poll, unlike
      // retries of session creation or sending messages.
      for (let attempt = 0; attempt < 8; attempt++) {
        const response = await fetch(`/api/whatsapp/connections/openwa/${connectionId}/qr`, { cache: 'no-store' })
        const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
        if (response.ok) {
          if (!data.qr || !data.expires_at) throw new Error(w('qrUnavailable'))
          setQr({ connectionId, value: data.qr, expiresAt: data.expires_at })
          return
        }
        if (attempt === 7 || (response.status !== 404 && response.status !== 409)) {
          throw new Error(data.error || w('qrUnavailable'))
        }
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
    } catch (error) {
      setQr(null)
      toast.error(error instanceof Error ? error.message : w('qrUnavailable'))
    } finally { setBusy(null) }
  }

  async function action(connectionId: string, actionName: 'refresh' | 'reconnect' | 'logout' | 'configure_webhook' | 'pause' | 'resume') {
    setBusy(`${actionName}:${connectionId}`)
    try {
      const response = await fetch(`/api/whatsapp/connections/openwa/${connectionId}`, {
        method: actionName === 'logout' ? 'DELETE' : actionName === 'refresh' ? 'GET' : 'POST',
        headers: actionName !== 'refresh' && actionName !== 'logout' ? { 'Content-Type': 'application/json' } : undefined,
        body: actionName !== 'refresh' && actionName !== 'logout' ? JSON.stringify({ action: actionName }) : undefined,
        cache: 'no-store',
      })
      const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
      if (!response.ok) {
        const stage = typeof data.stage === 'string' && /^[a-z_]{1,40}$/.test(data.stage) ? data.stage : null
        throw new Error(`${data.error || w('actionFailed')}${stage ? ` (stage: ${stage})` : ''}`)
      }
      if (actionName === 'logout') setQr(null)
      if (actionName === 'configure_webhook') toast.success(w('webhookConfigured'))
      if (actionName === 'pause') toast.success(w('sendingPaused'))
      if (actionName === 'resume') toast.success(w('sendingResumed'))
      await load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : w('actionFailed'))
    } finally { setBusy(null) }
  }

  async function removeConnection() {
    if (!pendingRemoval || busy !== null) return
    const connection = pendingRemoval
    setBusy(`remove:${connection.id}`)
    try {
      const response = await fetch(`/api/whatsapp/connections/openwa/${connection.id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove_from_wacrm' }),
        cache: 'no-store',
      })
      const data = await parseOpenWAApiResponse<OpenWAApiPayload>(response)
      if (!response.ok || !data.removed) throw new Error(data.error || w('removeSessionFailed'))
      setPendingRemoval(null)
      setQr((current) => current?.connectionId === connection.id ? null : current)
      toast.success(w('removeSessionSuccess'))
      await load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : w('removeSessionFailed'))
    } finally {
      setBusy(null)
    }
  }

  const selectedPilotConnection = connections.find((c) => c.id === selectedPilotId)
  const relatedPilotConnections = selectedPilotConnection?.phone_identity
    ? connections.filter((c) => c.phone_identity === selectedPilotConnection.phone_identity &&
      ['ready', 'connected'].includes(c.status)).map((c) => ({
      id: c.id, status: c.status,
    }))
    : []

  if (!canEditSettings) return null
  if (loading) return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>
  if (loadError) {
    // An unavailable API is not evidence that this tenant has zero sessions.
    // Never encourage admins to create duplicate sessions after a failed list.
    return <div className="mt-6 space-y-3">
      <Alert variant="destructive"><AlertTitle>{w('loadOpenwa')}</AlertTitle><AlertDescription>{loadError}</AlertDescription></Alert>
      <Button variant="outline" onClick={() => { setLoading(true); void load() }}><RefreshCw className="mr-2 h-4 w-4" />{w('refresh')}</Button>
    </div>
  }

  return <div id="wacrm-openwa-provider" className="mt-6 scroll-mt-6 space-y-4">

    {view === 'sessions' && <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold tracking-tight">{dashboardCopy.title}</h3>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{dashboardCopy.subtitle}</p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={busy !== null}
          onClick={() => { setLoading(true); void load() }}>
          <RefreshCw className="me-2 size-4" aria-hidden="true" />{w('refresh')}
        </Button>
      </div>
    <Card>
      <CardHeader><CardTitle>WhatsApp Web (OpenWA)</CardTitle><CardDescription>{w('openwaDesc')}</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <Alert><AlertTitle>{w('onboarding')}</AlertTitle><AlertDescription>{w('onboardingDesc')}</AlertDescription></Alert>
        {pilotEnforced !== null && <Alert variant={pilotEnforced ? 'default' : 'destructive'}>
          <AlertTitle>{w(pilotDevMode ? 'devPilotPerSessionTitle' : pilotEnforced ? 'pilotEnforceOn' : 'pilotEnforceOff')}</AlertTitle>
          <AlertDescription>{w(pilotDevMode ? 'devPilotAutoEnforceHint' : pilotEnforced ? 'pilotEnforceOnHint' : 'pilotEnforceOffHint')}</AlertDescription>
        </Alert>}
        <div className="grid gap-3 md:grid-cols-2">
          <div><Label htmlFor="openwa-name">{w('name')}</Label><Input id="openwa-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></div>
          <div><Label htmlFor="openwa-url">{w('baseUrl')}</Label><Input id="openwa-url" placeholder="https://openwa.example.com" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></div>
          <div><Label htmlFor="openwa-key">{w('apiKey')}</Label><Input id="openwa-key" type="password" autoComplete="new-password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} /></div>
        </div>
        {baseUrl.toLowerCase().includes('.trycloudflare.com') && <Alert>
          <AlertDescription>{w('quickTunnelWarning')}</AlertDescription>
        </Alert>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={checkGateway} disabled={busy !== null}>
            {busy === 'check' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {w('gatewayCheck')}
          </Button>
          <Button onClick={createConnection} disabled={busy !== null}>{busy === 'create' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{w('create')}</Button>
        </div>
      </CardContent>
    </Card>


      {connections.length === 0 && <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
        {dashboardCopy.empty}
      </div>}
    {connections.map((connection) => <Card key={connection.id}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">{connection.display_name || 'WhatsApp Web'}</CardTitle>
          {pilotDevMode && <Badge variant={connection.guardrail?.pilot_enabled === false ? 'secondary' : 'outline'}>
            {w(connection.guardrail?.pilot_enabled === false ? 'devPilotNormalMode' : 'devPilotProtected')}
          </Badge>}
        </div>
        <CardDescription>{w('status')} {(['creating', 'waiting_qr', 'authenticating', 'ready', 'connected', 'disconnected', 'reconnecting', 'restricted', 'failed', 'logged_out'] as const).includes(connection.status as 'ready') ? w(connection.status as 'creating' | 'waiting_qr' | 'authenticating' | 'ready' | 'connected' | 'disconnected' | 'reconnecting' | 'restricted' | 'failed' | 'logged_out') : connection.status}{connection.phone_identity ? ` · ${connection.phone_identity}` : ''}</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {connection.provider_metadata?.onboarding_reconciliation_required && <Alert variant="destructive">
          <AlertTitle>{w('reconciliationTitle')}</AlertTitle>
          <AlertDescription>
            {w('reconciliationDesc')}
            {connection.provider_metadata.onboarding_stage ? ` Stage: ${connection.provider_metadata.onboarding_stage}.` : ''}
            {connection.provider_metadata.onboarding_failure_code ? ` Code: ${connection.provider_metadata.onboarding_failure_code}.` : ''}
          </AlertDescription>
        </Alert>}
        {connection.phone_identity && connections.filter((item) => item.phone_identity === connection.phone_identity).length > 1 && <Alert>
          <AlertDescription>
            {w('duplicatePhoneNotice')}
            <span className="block mt-1 break-all text-xs">{w('connectionReference')}: {connection.id}</span>
          </AlertDescription>
        </Alert>}
        {connection.guardrail?.manual_paused && <Alert variant="destructive">
          <AlertTitle>{w('sendingPaused')}</AlertTitle>
          <AlertDescription>{w('pauseSendingHint')}</AlertDescription>
        </Alert>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => action(connection.id, 'refresh')}><RefreshCw className="mr-2 h-4 w-4" />{w('refresh')}</Button>
          {pilotDevMode && <Button variant="outline" size="sm" onClick={() => focusPilot(connection.id)}>
            {w('devPilotManageThisConnection')}
          </Button>}
          {pilotDevMode && (connection.outbound_review?.unreviewed_count ?? 0) > 0 &&
            <Button variant="outline" size="sm" onClick={() => focusReview(connection.id)}>
              <ShieldAlert className="me-2 size-4 text-amber-600" aria-hidden="true" />
              {connection.outbound_review?.unreviewed_count} {ar ? 'تحتاج مراجعة' : 'Needs review'}
            </Button>}
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => openSessionSettings(connection)}>
            <Settings2 className="mr-2 h-4 w-4" />{w('editSessionSettings')}
          </Button>
          {['creating', 'waiting_qr', 'authenticating', 'disconnected'].includes(connection.status) && <Button variant="outline" size="sm" onClick={() => showQr(connection.id)}><QrCode className="mr-2 h-4 w-4" />{w('showQr')}</Button>}
          {['disconnected', 'failed'].includes(connection.status) && <Button variant="outline" size="sm" onClick={() => action(connection.id, 'reconnect')}><RotateCcw className="mr-2 h-4 w-4" />{w('reconnect')}</Button>}
          {connection.has_session && connection.status !== 'logged_out' && <Button variant="outline" size="sm" onClick={() => testWebhookRotation ? openSessionSettings(connection, true) : action(connection.id, 'configure_webhook')} disabled={busy === `configure_webhook:${connection.id}`}><Webhook className="mr-2 h-4 w-4" />{w('configureWebhook')}</Button>}
          {connection.status !== 'logged_out' && <Button variant="outline" size="sm" onClick={() => action(connection.id, 'logout')}><LogOut className="mr-2 h-4 w-4" />{w('logout')}</Button>}
          {connection.guardrail?.manual_paused
            ? !pilotDevMode && <Button variant="outline" size="sm" onClick={() => action(connection.id, 'resume')} disabled={busy !== null}>
                <Play className="mr-2 h-4 w-4" />{w('resumeSending')}
              </Button>
            : <Button variant="destructive" size="sm" onClick={() => action(connection.id, 'pause')}>
                <Pause className="mr-2 h-4 w-4" />{w('pauseSending')}
              </Button>}
          <Button variant="outline" size="sm" onClick={() => setPendingRemoval(connection)}
            disabled={busy !== null} className="text-destructive hover:text-destructive">
            <Trash2 className="mr-2 h-4 w-4" />{w('removeFromWacrm')}
          </Button>
        </div>
        {qr?.connectionId === connection.id && <div className="rounded-md border p-4">
          <p className="mb-3 text-sm font-medium">{w('qrPayload')}</p>
          <Image src={qr.value} alt={w('qrPayload')} width={256} height={256} unoptimized className="rounded bg-white p-2" />
          <p className="mt-2 text-xs text-muted-foreground">{w('expires')} {new Date(qr.expiresAt).toLocaleTimeString()}. {w('qrHint')}</p>
        </div>}
      </CardContent>
    </Card>)}

    </div>}

    {view === 'pilot' && <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold tracking-tight">{dashboardCopy.pilotTitle}</h3>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{dashboardCopy.pilotDesc}</p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={busy !== null}
          onClick={() => { setLoading(true); void load() }}>
          <RefreshCw className="me-2 size-4" aria-hidden="true" />{w('refresh')}
        </Button>
      </div>
      {pilotEnforced !== null && <Alert variant={pilotEnforced ? 'default' : 'destructive'}>
        <AlertTitle>{w(pilotDevMode ? 'devPilotPerSessionTitle' : pilotEnforced ? 'pilotEnforceOn' : 'pilotEnforceOff')}</AlertTitle>
        <AlertDescription>{w(pilotDevMode ? 'devPilotAutoEnforceHint' : pilotEnforced ? 'pilotEnforceOnHint' : 'pilotEnforceOffHint')}</AlertDescription>
      </Alert>}
      {!pilotDevMode && <Alert><AlertDescription>{dashboardCopy.pilotUnavailable}</AlertDescription></Alert>}
    {pilotDevMode && connections.length > 0 && <div ref={pilotSectionRef} className="space-y-3 scroll-mt-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{w('devPilotHubTitle')}</CardTitle>
          <CardDescription>{w('devPilotHubHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Label htmlFor="openwa-pilot-selector">{w('devPilotChooseConnection')}</Label>
          <select id="openwa-pilot-selector" className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={selectedPilotId} onChange={(e) => setSelectedPilotId(e.target.value)}>
            {connections.map((c) => <option key={c.id} value={c.id}>
              {c.display_name || 'WhatsApp Web'} · {c.status} · {c.id.slice(0, 8)}
            </option>)}
          </select>
          {selectedPilotId && <p className="break-all text-xs text-muted-foreground">
            {w('connectionReference')}: {selectedPilotId}
            {' · '}{w('devPilotState')}: {connections.find((c) => c.id === selectedPilotId)?.status ?? 'unknown'}
          </p>}
        </CardContent>
      </Card>
      {selectedPilotId && <OpenWAPilotControls key={selectedPilotId}
        connectionId={selectedPilotId} relatedConnections={relatedPilotConnections}
        onPilotChange={() => { void load() }} />}
    </div>}


    </div>}

    {view === 'delivery' && <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold tracking-tight">{dashboardCopy.deliveryTitle}</h3>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{dashboardCopy.deliveryDesc}</p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={busy !== null}
          onClick={() => { setLoading(true); void load() }}>
          <RefreshCw className="me-2 size-4" aria-hidden="true" />{w('refresh')}
        </Button>
      </div>
      {!pilotDevMode && <Alert><AlertDescription>{dashboardCopy.reviewUnavailable}</AlertDescription></Alert>}
    {pilotDevMode && connections.length > 0 && <div ref={reviewSectionRef}
      className="scroll-mt-6">
      <OpenWAOutboundReviewHub connections={connections} expanded={reviewExpanded}
        selectedConnectionId={selectedReviewId}
        onToggle={() => setReviewExpanded(previous => !previous)}
        onSelectConnection={setSelectedReviewId}
        onReviewed={() => { void load() }} />
    </div>}


      <Card className="border-border/70">
        <CardHeader>
          <CardTitle className="text-base">{w('reconciliationTitle')}</CardTitle>
          <CardDescription>{dashboardCopy.deliveryDesc}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {connections.length > 0 ? <>
            <Label htmlFor="openwa-delivery-selector">{dashboardCopy.select}</Label>
            <select id="openwa-delivery-selector"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={selectedReviewId || connections[0].id}
              onChange={event => setSelectedReviewId(event.target.value)}>
              {connections.map(connection => <option key={connection.id} value={connection.id}>
                {connection.display_name || 'WhatsApp Web'} · {connection.status}
              </option>)}
            </select>
            <OpenWAReconciliation key={selectedReviewId || connections[0].id}
              connectionId={selectedReviewId || connections[0].id} />
          </> : <p className="text-sm text-muted-foreground">{dashboardCopy.deliveryEmpty}</p>}
        </CardContent>
      </Card>
    </div>}

    {view === 'sessions' && <>
    <Dialog open={editingConnection !== null} onOpenChange={(open) => {
      if (!open && busy === null) { setEditingConnection(null); setEditApiKey('') }
    }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{w('editSessionSettings')}</DialogTitle>
          <DialogDescription>
            {editingConnection?.display_name || 'WhatsApp Web'}
            {editingConnection?.phone_identity ? ` · ${editingConnection.phone_identity}` : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="openwa-edit-name">{w('name')}</Label>
            <Input id="openwa-edit-name" value={editName} maxLength={120}
              onChange={(event) => setEditName(event.target.value)} disabled={busy !== null} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="openwa-edit-url">{w('baseUrl')}</Label>
            <Input id="openwa-edit-url" type="url" placeholder="https://openwa.example.com"
              value={editBaseUrl} onChange={(event) => setEditBaseUrl(event.target.value)}
              disabled={busy !== null || !gatewayRotationAllowed} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="openwa-edit-key">{w('apiKey')}</Label>
            <Input id="openwa-edit-key" type="password" autoComplete="new-password"
              placeholder={w('sessionApiKeyPlaceholder')} value={editApiKey}
              onChange={(event) => setEditApiKey(event.target.value)}
              disabled={busy !== null || !gatewayRotationAllowed} />
            <p className="text-xs text-muted-foreground">{w('sessionApiKeyHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="openwa-edit-webhook">{w('sessionWebhookUrl')}</Label>
            <Input id="openwa-edit-webhook" type="url"
              placeholder={testWebhookUrl ?? "https://wacrm.example.com/api/whatsapp/openwa/webhook"}
              value={editWebhookUrl} onChange={(event) => setEditWebhookUrl(event.target.value)}
              disabled={busy !== null || !customWebhookAllowed} />
            <p className="text-xs text-muted-foreground">{testWebhookRotation
              ? (ar ? 'عند تغيّر رابط Cloudflare، الصق عنوان WACRM الجديد هنا. سيعرض التطبيق رابط OpenWA الفعلي قبل استبداله.' : 'When the Cloudflare tunnel changes, paste the new WACRM URL here. Review the live OpenWA URL before replacing it.')
              : w('sessionWebhookHint')}</p>
          </div>
          {editBaseUrl.toLowerCase().includes('.trycloudflare.com') && <Alert>
            <AlertDescription>{w('quickTunnelWarning')}</AlertDescription>
          </Alert>}
          {!gatewayRotationAllowed && <Alert>
            <AlertDescription>{w('sessionGatewayTestOnly')}</AlertDescription>
          </Alert>}
          <p className="text-xs text-muted-foreground">{w('sessionSettingsIdentityHint')}</p>
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => { setEditingConnection(null); setEditApiKey('') }}
            disabled={busy !== null}>{w('removeSessionCancel')}</Button>
          {gatewayRotationAllowed && <Button variant="outline" onClick={() => void checkEditedGateway()}
            disabled={busy !== null || !editBaseUrl.trim() || !editApiKey.trim()}>
            {busy?.startsWith('check_settings:') && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {w('gatewayCheck')}
          </Button>}
          <Button onClick={() => void saveSessionSettings()} disabled={busy !== null || !editingConnection}>
            {busy?.startsWith('save_settings:') && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {w('sessionSettingsSave')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={pendingRemoval !== null} onOpenChange={(open) => { if (!open && busy === null) setPendingRemoval(null) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{w('removeSessionTitle')}</DialogTitle>
          <DialogDescription>
            {pendingRemoval?.display_name || 'WhatsApp Web'}
            {pendingRemoval?.phone_identity ? ` · ${pendingRemoval.phone_identity}` : ''}
          </DialogDescription>
        </DialogHeader>
        <Alert variant="destructive">
          <AlertDescription>{w('removeSessionWarning')}</AlertDescription>
        </Alert>
        <DialogFooter>
          <Button variant="outline" onClick={() => setPendingRemoval(null)} disabled={busy !== null}>
            {w('removeSessionCancel')}
          </Button>
          <Button variant="destructive" onClick={() => void removeConnection()} disabled={busy !== null || !pendingRemoval}>
            {busy?.startsWith('remove:') && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {w('removeSessionConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>}
  </div>
}
