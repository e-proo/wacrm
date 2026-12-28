import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../messages/ar.json';
import {
  outreachReleaseAttempt,
  parseOutreachReleaseState,
  readOutreachReleaseState,
  shouldMountOutreachRelease,
  submitOutreachRelease,
} from './outreach-release-contract';
import { OutreachReleasePanelView } from './outreach-release-panel';

type ViewProps = React.ComponentProps<typeof OutreachReleasePanelView>;

function markup(state: ViewProps['state'], extra: Partial<ViewProps> = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="ar" timeZone="UTC" messages={ar}>
      <div dir="rtl">
        <OutreachReleasePanelView
          state={state}
          busy={false}
          notice={null}
          onRelease={vi.fn()}
          onRefresh={vi.fn()}
          {...extra}
        />
      </div>
    </NextIntlClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('outreach release contact card (SOF-115C)', () => {
  it('mounts only with an explicit preview flag and the existing management capability', () => {
    expect(shouldMountOutreachRelease(undefined, 'owner')).toBe(false);
    expect(shouldMountOutreachRelease('false', 'admin')).toBe(false);
    expect(shouldMountOutreachRelease('true', null)).toBe(false);
    expect(shouldMountOutreachRelease('true', 'agent')).toBe(false);
    expect(shouldMountOutreachRelease('true', 'viewer')).toBe(false);
    expect(shouldMountOutreachRelease('true', 'admin')).toBe(true);
    expect(shouldMountOutreachRelease('true', 'owner')).toBe(true);
  });

  it('only offers the Arabic action for established eligibility', () => {
    for (const state of ['loading', 'waiting', 'admin_blocked', 'not_suppressed', 'unavailable'] as const) {
      expect(markup(state)).not.toContain('السماح بالرسائل الجديدة');
    }
    expect(markup('eligible')).toContain('السماح بالرسائل الجديدة');
    expect(markup('eligible')).toContain('dir="rtl"');
    expect(markup('eligible', { busy: true })).toMatch(/<button[^>]* disabled/);
  });

  it('reports confirmed release without promising send or reactivating the previous queue', () => {
    const html = markup('not_suppressed', { notice: 'released' });
    expect(html).toContain('سُمح بالرسائل الجديدة فقط');
    expect(html).toContain('لم تُرسل رسالة ولم يُستأنف الطابور السابق');
    expect(html).not.toContain('<button');
    const independentlyBlocked = markup('admin_blocked', { notice: 'released' });
    expect(independentlyBlocked).toContain('ما زال الحظر الإداري قائمًا');
    expect(independentlyBlocked).toContain('لم تُرسل رسالة');
    expect(independentlyBlocked).not.toContain('<button');
  });

  it('fails closed on malformed or unknown eligibility', () => {
    for (const raw of [null, { state: 'allowed' }, { state: 'eligible' }, { state: 'eligible', version: 7 }, { state: 'eligible', version: '   ' }, { state: 'eligible', version: 'not-a-version' }]) {
      expect(parseOutreachReleaseState(raw)).toEqual({ state: 'unavailable' });
    }
    expect(parseOutreachReleaseState({ state: 'eligible', version: '1f3e4ff8-65f1-4e04-bbdc-9f4ccc5d3211' })).toEqual({
      state: 'eligible',
      version: '1f3e4ff8-65f1-4e04-bbdc-9f4ccc5d3211',
    });
  });

  it('checks status with a scoped, non-cacheable GET', async () => {
    const fetchStub = vi.fn().mockResolvedValue(Response.json({ state: 'waiting' }));
    vi.stubGlobal('fetch', fetchStub);
    const signal = new AbortController().signal;
    expect(await readOutreachReleaseState('customer & scope', signal)).toEqual({ state: 'waiting' });
    expect(fetchStub).toHaveBeenCalledExactlyOnceWith(
      '/api/agent-tasks/outreach-suppression/release?contactId=customer+%26+scope',
      { cache: 'no-store', credentials: 'same-origin', signal },
    );
  });

  it('only POSTs the release contract; handles stale and unknown responses without reporting success', async () => {
    const fetchStub = vi.fn()
      .mockResolvedValueOnce(Response.json({ released: true, replayed: false }))
      .mockResolvedValueOnce(Response.json({}, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ released: true }))
      .mockRejectedValueOnce(new Error('lost response'));
    vi.stubGlobal('fetch', fetchStub);
    const attempt = { contactId: 'abc', version: 'v1', requestId: 'r1' };
    const signal = new AbortController().signal;
    expect(await submitOutreachRelease(attempt, signal)).toBe('released');
    expect(await submitOutreachRelease(attempt, signal)).toBe('stale');
    expect(await submitOutreachRelease(attempt, signal)).toBe('unconfirmed');
    expect(await submitOutreachRelease(attempt, signal)).toBe('unconfirmed');
    for (const [url, init] of fetchStub.mock.calls) {
      expect(url).toBe('/api/agent-tasks/outreach-suppression/release');
      expect(init).toMatchObject({ method: 'POST', signal, credentials: 'same-origin' });
      expect(JSON.parse(init.body)).toEqual(attempt);
    }
  });

  it('reuses the request ID for the same contact and version, never across a replacement', () => {
    const makeId = vi.fn().mockReturnValueOnce('r1').mockReturnValueOnce('r2').mockReturnValueOnce('r3');
    const first = outreachReleaseAttempt(null, 'a', 'v1', makeId);
    expect(outreachReleaseAttempt(first, 'a', 'v1', makeId)).toBe(first);
    expect(outreachReleaseAttempt(first, 'a', 'v2', makeId).requestId).toBe('r2');
    expect(outreachReleaseAttempt(first, 'b', 'v1', makeId).requestId).toBe('r3');
  });
});
