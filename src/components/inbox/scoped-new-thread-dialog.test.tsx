import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string) => key,
}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <div data-dialog-open="true">{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <footer>{children}</footer>,
}))
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
}))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ from: () => ({}) }) }))
vi.mock('@/lib/inbox/scoped-list-model', () => ({
  fetchInbox: vi.fn(),
  validId: (value: unknown) => typeof value === 'string',
}))

import { ScopedNewThreadDialog } from './scoped-new-thread-dialog'
import type { InboxContext } from '@/lib/inbox/scoped-list-model'

describe('ScopedNewThreadDialog component', () => {
  it('renders the existing-contact flow with an explicit channel and session and no send action', () => {
    const markup = renderToStaticMarkup(React.createElement(ScopedNewThreadDialog, {
      ctx: { accountId: 'account-1', userId: 'user-1' } as InboxContext,
      open: true,
      onOpenChange: vi.fn(),
      onCreated: vi.fn(),
    }))
    expect(markup).toContain('actionNewThread')
    expect(markup).toContain('actionNewThreadNotice')
    expect(markup).toContain('actionChooseSender')
    expect(markup).toContain('actionFindContact')
    expect(markup).toContain('actionOpenThread')
    expect(markup).toContain('role="group"')
    expect(markup).toContain('aria-label="actionRecipientMode"')
    expect(markup).toContain('aria-pressed="true"')
    expect(markup).toContain('aria-pressed="false"')
    expect(markup).toContain('chooseChannel')
    expect(markup).toContain('actionNewPhoneMode')
    expect(markup).not.toContain('actionNewPhoneHelp')
    expect(markup).not.toContain('identityVerifyButton')
    expect(markup).not.toContain('send-message')
  })

  it('does not render or trigger work when closed', () => {
    const markup = renderToStaticMarkup(React.createElement(ScopedNewThreadDialog, {
      ctx: { accountId: 'account-1', userId: 'user-1' } as InboxContext,
      open: false,
      onOpenChange: vi.fn(),
      onCreated: vi.fn(),
    }))
    expect(markup).toBe('')
  })
})
