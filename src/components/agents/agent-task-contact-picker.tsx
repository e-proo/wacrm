'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { OperationStatus } from '@/components/ui/operation-status'
import { coverageSelectionPresentation } from './agent-task-contact-status'

interface Contact {
  id: string
  name: string | null
  phone: string
}
interface ContactResponse {
  contacts: Contact[]
  eligibility: { eligible: boolean; reason?: string } | null
  eligibilityById?: Record<string, { eligible: boolean; reason?: string }>
}

async function fetchContacts(url: string, signal: AbortSignal): Promise<ContactResponse> {
  const response = await fetch(url, { cache: 'no-store', signal })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok || !body || typeof body !== 'object') {
    throw new Error('تعذّر تحميل جهات الاتصال من WACRM')
  }
  return body as ContactResponse
}

/** Live, account-scoped CRM contacts. Never an independent outreach list.
 * A highlighted contact must still match the Coverage domain resolver and
 * pass DB tenant, consent, opt-out, budget and WhatsApp Pilot admission.
 */
export function AgentTaskContactPicker({
  selectedContactId, onChange, coverageRequestId, disabled = false,
  onEligibilityChange,
}: {
  selectedContactId: string | null
  onChange: (id: string | null) => void
  coverageRequestId: string
  disabled?: boolean
  onEligibilityChange?: (eligible: boolean | null) => void
}) {
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<Contact[]>([])
  const [chosen, setChosen] = useState<Contact | null>(null)
  const [eligible, setEligible] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Search is server-side, limited and tenant-scoped. The user's query never
  // becomes SQL: only the API constructs a sanitized PostgREST expression.
  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const result = await fetchContacts(
          '/api/agent-tasks/contacts?q=' + encodeURIComponent(search),
          abort.signal,
        )
        if (!abort.signal.aborted) { setItems(result.contacts); setError(null) }
      } catch (cause) {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'تعذّر تحميل جهات الاتصال.')
      } finally {
        if (!abort.signal.aborted) setLoading(false)
      }
    }, 250)
    return () => { clearTimeout(timer); abort.abort() }
  }, [search])

  // A selection is only a client-side preview. The Task creation service
  // independently performs the same domain eligibility check at commit time.
  useEffect(() => {
    if (!selectedContactId) {
      setChosen(null)
      setEligible(null)
      onEligibilityChange?.(null)
      return
    }
    const abort = new AbortController()
    const verify = async () => {
      setEligible(null)
      onEligibilityChange?.(null)
      try {
        const params = new URLSearchParams({
          contactId: selectedContactId,
          ...(coverageRequestId ? { coverageRequestId } : {}),
        })
        const result = await fetchContacts('/api/agent-tasks/contacts?' + params, abort.signal)
        if (abort.signal.aborted) return
        setChosen(result.contacts[0] ?? null)
        const value = coverageRequestId ? result.eligibility?.eligible === true : null
        setEligible(value)
        onEligibilityChange?.(value)
      } catch (cause) {
        if (!abort.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'تعذّر التحقق من جهة الاتصال.')
          onEligibilityChange?.(false)
          setEligible(false)
        }
      }
    }
    void verify()
    return () => abort.abort()
  }, [selectedContactId, coverageRequestId, onEligibilityChange])

  const choices = useMemo(() => {
    const all = chosen ? [chosen, ...items] : items
    return all.filter((item, i, list) =>
      list.findIndex((candidate) => candidate.id === item.id) === i)
  }, [items, chosen])

  return (
    <div className="space-y-2 rounded-md border p-3">
      <p className="text-sm font-medium">جهة الاتصال المستهدفة من WACRM</p>
      <p className="text-xs text-muted-foreground">
        ابحث بالاسم أو الرقم واختر جهة موجودة. مطابقة سجل التغطيات توصية فقط؛
        لا تُتجاوز موافقة واتساب أو حدود الرسائل.
      </p>
      <Input value={search} disabled={disabled}
        onChange={(e) => setSearch(e.target.value)} placeholder="ابحث عن اسم أو رقم جهة الاتصال..."
        aria-label="البحث في جهات الاتصال" />
      <select value={selectedContactId ?? ''} disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
        className="h-10 w-full rounded-md border bg-background px-3 text-sm"
        aria-label="اختر جهة اتصال المهمة">
        <option value="">— اختر جهة اتصال صراحةً —</option>
        {choices.map((contact) => (
          <option key={contact.id} value={contact.id}>
            {contact.name?.trim() || 'بدون اسم'} · {contact.phone}
          </option>
        ))}
      </select>
      {loading ? <p className="text-xs text-muted-foreground">تحميل جهات الاتصال...</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {selectedContactId && coverageRequestId && eligible === false ? (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          لا يوجد سجل تغطية مطابق سابق؛ هذا تنبيه استشاري، وليس شرطًا لاختيار الجهة.
        </p>
      ) : null}
      {selectedContactId && coverageRequestId && eligible === true ? (
        <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">
          جهة الاتصال تطابق بيانات المورد لهذا الطلب. تظل صلاحيات الإرسال والحظر والاشتراك خاضعة لفحوص الخادم.
        </p>
      ) : null}
    </div>
  )
}


/**
 * One Task, multiple explicit CRM recipients. Each selected identity is shown
 * separately and checked for CRM ownership. Supplier matching is advisory;
 * the server still blocks missing/foreign/requester identities.
 * Selecting a contact never initiates WhatsApp delivery.
 */
export function AgentTaskMultiContactPicker({
  selectedContactIds, onChange, coverageRequestId, maxSelected = 20,
  disabled = false, onEligibilityChange,
  allowPhoneRegistration = false, whatsappConnectionId = null,
}: {
  selectedContactIds: readonly string[]
  onChange: (ids: string[]) => void
  coverageRequestId: string
  maxSelected?: number
  disabled?: boolean
  onEligibilityChange?: (eligible: boolean | null) => void
  allowPhoneRegistration?: boolean
  whatsappConnectionId?: string | null
}) {
  const [newPhone, setNewPhone] = useState('')
  const [newName, setNewName] = useState('')
  const [phoneCallOptIn, setPhoneCallOptIn] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [registrationNotice, setRegistrationNotice] = useState(false)
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<Contact[]>([])
  const [chosen, setChosen] = useState<Contact[]>([])
  const [verified, setVerified] = useState<Record<string, { eligible: boolean; reason?: string }>>({})
  const [loading, setLoading] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const key = selectedContactIds.join(',')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const restoreSearchFocus = useRef(false)

  useEffect(() => {
    if (!restoreSearchFocus.current) return
    restoreSearchFocus.current = false
    searchInputRef.current?.focus()
  }, [key])

  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const result = await fetchContacts(
          '/api/agent-tasks/contacts?q=' + encodeURIComponent(search), abort.signal,
        )
        if (!abort.signal.aborted) { setResults(result.contacts); setError(null) }
      } catch (cause) {
        if (!abort.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'تعذّر البحث عن جهات الاتصال.')
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false)
      }
    }, 250)
    return () => { abort.abort(); clearTimeout(timer) }
  }, [search])

  useEffect(() => {
    if (!key || !coverageRequestId) {
      setChosen([])
      setVerified({})
      setChecking(false)
      onEligibilityChange?.(null)
      return
    }
    const abort = new AbortController()
    setChecking(true)
    setVerified({})
    onEligibilityChange?.(null)
    const verify = async () => {
      try {
        const params = new URLSearchParams({
          contactIds: key,
          coverageRequestId,
        })
        const response = await fetchContacts(
          '/api/agent-tasks/contacts?' + params.toString(), abort.signal,
        )
        if (abort.signal.aborted) return
        setChosen(response.contacts)
        const statuses = response.eligibilityById ?? {}
        setVerified(statuses)
        onEligibilityChange?.(selectedContactIds.every(id =>
          statuses[id]?.reason !== 'contact_not_found' &&
          statuses[id]?.reason !== 'requester_contact' &&
          response.contacts.some(contact => contact.id === id)))
        setError(null)
      } catch (cause) {
        if (!abort.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'تعذّر التحقق من المستهدفين.')
          setChosen([])
          setVerified({})
          onEligibilityChange?.(false)
        }
      } finally {
        if (!abort.signal.aborted) setChecking(false)
      }
    }
    void verify()
    return () => abort.abort()
  // key uniquely captures the ordered selected IDs; avoid restarting checks
  // when only the parent array identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, coverageRequestId, onEligibilityChange])

  const known = useMemo(() => {
    const all = [...chosen, ...results]
    return new Map(all.map(contact => [contact.id, contact]))
  }, [chosen, results])
  const max = Math.max(1, Math.min(20, maxSelected))

  async function addPhoneContact() {
    if (disabled || registering || !allowPhoneRegistration ||
        !whatsappConnectionId || !coverageRequestId || !phoneCallOptIn ||
        selectedContactIds.length >= max) return
    setRegistering(true)
    setRegistrationNotice(false)
    setError(null)
    try {
      const response = await fetch('/api/agent-tasks/contacts', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: newPhone, name: newName,
          whatsappConnectionId, coverageRequestId,
          consent_method: 'phone_call', whatsapp_opt_in_confirmed: true }),
      })
      const result: { contact?: Contact; error?: string } = await response.json()
      if (!response.ok || !result.contact?.id) {
        throw new Error(result.error || 'تعذّر تسجيل الرقم في CRM')
      }
      if (!selectedContactIds.includes(result.contact.id)) {
        onChange([...selectedContactIds, result.contact.id])
      }
      setNewPhone(''); setNewName(''); setPhoneCallOptIn(false)
      setRegistrationNotice(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر إضافة الرقم.')
    } finally { setRegistering(false) }
  }

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div>
        <p className="text-sm font-medium">الأرقام المستهدفة لهذه المهمة</p>
        <p className="text-xs text-muted-foreground">
          أضف عدة جهات من CRM بالاسم أو الرقم. سيتم التعامل مع كل رقم كمستهدف مستقل،
          مطابقة سجل التغطيات توصية فقط، ويمكنك اختيار جهة معروفة دون سجل سابق.
          يظل الحظر والموافقة وحدود واتساب إلزامية.
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        تم اختيار {selectedContactIds.length} من {max} مستهدفين متاحين لهذه المهمة
      </p>
      {selectedContactIds.length ? (
        <ul className="space-y-1" aria-label="الأرقام المختارة للمهمة">
          {selectedContactIds.map((id, index) => {
            const contact = known.get(id)
            const status = coverageSelectionPresentation(checking,verified[id])
            return (
              <li key={id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3 text-sm">
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="break-words font-medium">
                    {index + 1}. {contact?.name?.trim() || 'جهة اتصال'}
                    <p dir="ltr" className="break-all text-start text-xs font-normal text-muted-foreground">{contact?.phone ?? '—'}</p>
                  </div>
                  <OperationStatus {...status} description="سجل التغطية فقط؛ لا يثبت إذن الإرسال." />
                </div>
                <Button type="button" variant="outline" size="sm" disabled={disabled}
                  aria-label={`إزالة المستهدف ${contact?.name?.trim() || contact?.phone || index+1}`}
                  onClick={() => {
                    restoreSearchFocus.current = true
                    onChange(selectedContactIds.filter(value => value !== id))
                  }}>
                  إزالة
                </Button>
              </li>
            )
          })}
        </ul>
      ) : <p className="text-xs text-muted-foreground">لم تحدد أي رقم بعد.</p>}
      <Input ref={searchInputRef} value={search} disabled={disabled || selectedContactIds.length >= max}
        onChange={e => setSearch(e.target.value)}
        placeholder="ابحث عن اسم أو رقم موجود في جهات الاتصال..."
        aria-label="البحث عن أرقام لإضافتها للمهمة" />
      <div className="max-h-44 space-y-1 overflow-y-auto">
        {results.filter(contact => !selectedContactIds.includes(contact.id)).map(contact => (
          <button key={contact.id} type="button"
            disabled={disabled || selectedContactIds.length >= max}
            aria-label={`إضافة ${contact.name?.trim() || contact.phone} إلى مستهدفي المهمة`}
            onClick={() => onChange([...selectedContactIds, contact.id])}
            className="block w-full rounded-md border p-2 text-start text-sm hover:bg-muted disabled:opacity-50">
            + {contact.name?.trim() || 'بدون اسم'} · {contact.phone}
          </button>
        ))}
      </div>
      {allowPhoneRegistration && <section className="space-y-2 rounded-md border p-3">
        <p className="text-sm font-medium">إضافة رقم جديد للمهمة بعد موافقته هاتفيًا</p>
        <p className="text-xs text-muted-foreground">لا تحتاج إلى إدخال الرقم في جهات الاتصال مسبقًا؛ سيُسجَّل تلقائيًا في CRM عند إضافته. هذا يسجل جهة الاتصال فقط؛ لا يحفظ موافقة إرسال مستقلة، ولا يعتمد الرقم في Pilot أو يرسل رسالة.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={newName} disabled={disabled || registering} onChange={e => setNewName(e.target.value)} placeholder="اسم العميل (اختياري)" aria-label="اسم جهة الاتصال الجديدة (اختياري)" maxLength={80} />
          <Input value={newPhone} disabled={disabled || registering} onChange={e => setNewPhone(e.target.value)} placeholder="+9677XXXXXXXX" aria-label="رقم جهة الاتصال الدولي" dir="ltr" />
        </div>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={phoneCallOptIn} disabled={disabled || registering}
            onChange={e => setPhoneCallOptIn(e.target.checked)} />
          <span>أؤكد أن صاحب الرقم وافق صراحةً خلال المكالمة الهاتفية على تلقي رسائل واتساب لهذه المهمة.</span>
        </label>
        <Button type="button" variant="outline"
          disabled={disabled || registering || !newPhone.trim() || !phoneCallOptIn || selectedContactIds.length >= max}
          onClick={() => void addPhoneContact()}>
          {registering ? 'جارٍ تسجيل الرقم...' : 'إضافة الرقم إلى المستهدفين'}
        </Button>
        {registrationNotice ? <OperationStatus tone="neutral" announce
          label="تم تسجيل جهة الاتصال"
          description="لم تُسجّل موافقة إرسال مستقلة ولم تُرسل رسالة." /> : null}
      </section>}
      {loading ? <p className="text-xs text-muted-foreground">جارٍ تحميل النتائج...</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {selectedContactIds.length > 0 && !checking &&
        selectedContactIds.some(id => verified[id]?.eligible !== true) ? (
          <p role="alert" className="text-xs text-amber-700 dark:text-amber-400">
            تنبيه فقط: بعض الجهات لا تملك سجل تغطية مطابقًا، لكن يمكن اختيارها
            يدويًا. لا يسمح ذلك بتجاوز عدم الموافقة أو حظر التواصل.
          </p>
        ) : null}
      {selectedContactIds.length > 0 && !checking &&
        selectedContactIds.every(id => verified[id]?.eligible === true) ? (
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">
            كل الجهات لديها سجل تغطية مطابق. فحوص موافقة WhatsApp والحدود
            والرسائل السابقة ستُطبّق مجددًا عند الإرسال لكل رقم.
          </p>
        ) : null}
    </div>
  )
}
