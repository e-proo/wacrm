'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  outreachReleaseAttempt,
  readOutreachReleaseState,
  submitOutreachRelease,
  type OutreachReleaseAttempt,
  type OutreachReleaseState,
} from './outreach-release-contract';

type Status = OutreachReleaseState['state'] | 'loading';
type Notice = 'released' | 'stale' | 'unconfirmed';

export function OutreachReleasePanelView({
  state, busy, notice, onRelease, onRefresh,
}: {
  state: Status;
  busy: boolean;
  notice: Notice | null;
  onRelease: () => void;
  onRefresh: () => void;
}) {
  const t = useTranslations('Contacts.detailView.outreachRelease');
  return (
    <section className="mt-4 space-y-2 rounded-md border border-border p-3" aria-label={t('heading')}>
      <h3 className="text-sm font-medium">{t('heading')}</h3>
      <div aria-live="polite" aria-atomic="true">
        <p className="text-sm text-muted-foreground">{t(state)}</p>
        {notice && <p className="text-sm">{t(notice)}</p>}
      </div>
      {state === 'eligible' && (
        <Button type="button" size="sm" variant="outline" onClick={onRelease} disabled={busy}>
          {t('allowNew')}
        </Button>
      )}
      {(state === 'unavailable' || state === 'waiting') && (
        <Button type="button" size="sm" variant="outline" onClick={onRefresh} disabled={busy}>
          {t('refresh')}
        </Button>
      )}
    </section>
  );
}

export function OutreachReleasePanel({ contactId }: { contactId: string }) {
  // Caller keys by viewer, account and contact. Cleanup aborts previous-scope reads,
  // and the signal check prevents even a late response from updating this panel.
  const current = useRef<AbortController | null>(null);
  const attempt = useRef<OutreachReleaseAttempt | null>(null);
  const posting = useRef(false);
  const [data, setData] = useState<OutreachReleaseState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    void readOutreachReleaseState(contactId, controller.signal).then((next) => {
      if (!controller.signal.aborted) setData(next);
    });
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [contactId]);

  async function refresh() {
    if (posting.current) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setData(null);
    setNotice(null);
    const next = await readOutreachReleaseState(contactId, controller.signal);
    if (!controller.signal.aborted) setData(next);
  }

  async function release() {
    if (posting.current || data?.state !== 'eligible') return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    posting.current = true;
    setBusy(true);
    setNotice(null);
    try {
      attempt.current = outreachReleaseAttempt(attempt.current, contactId, data.version, () => crypto.randomUUID());
      const outcome = await submitOutreachRelease(attempt.current, controller.signal);
      if (controller.signal.aborted) return;
      setData(null);
      if (outcome !== 'released') setNotice(outcome);
      const next = await readOutreachReleaseState(contactId, controller.signal);
      if (controller.signal.aborted) return;
      // A newer restriction may exist by the time a successful receipt arrives.
      // The fresh state is authoritative, so an old success cannot label it lifted.
      if (outcome === 'released' && (next.state === 'not_suppressed' || next.state === 'admin_blocked')) {
        setNotice('released');
      }
      if (next.state !== 'eligible' || next.version !== attempt.current.version) attempt.current = null;
      setData(next);
    } catch {
      if (!controller.signal.aborted) {
        setData({ state: 'unavailable' });
        setNotice('unconfirmed');
      }
    } finally {
      posting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <OutreachReleasePanelView
      state={data?.state ?? 'loading'}
      busy={busy}
      notice={notice}
      onRelease={release}
      onRefresh={refresh}
    />
  );
}
