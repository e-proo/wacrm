import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OperationStatus } from './operation-status'
import { AgentTaskMultiContactPicker } from '../agents/agent-task-contact-picker'

describe('SOF-105 shared status accessibility and presentation contract', () => {
  it('shows localized state and description without relying on color', () => {
    const html = renderToStaticMarkup(React.createElement(OperationStatus,{
      tone:'blocked',label:'متوقف',description:'تشغيل العامل غير مصرح به',
    }))
    expect(html).toContain('متوقف')
    expect(html).toContain('تشغيل العامل غير مصرح به')
    expect(html).toContain('data-tone="blocked"')
    expect(html).not.toContain('role="status"')
    expect(html).not.toContain('aria-atomic')
  })

  it('uses an atomic polite status announcement only when requested', () => {
    const html = renderToStaticMarkup(React.createElement(OperationStatus,{
      tone:'attention',label:'Awaiting verification',announce:true,
    }))
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-atomic="true"')
    expect(html).toContain('Awaiting verification')
  })

  it.each(['positive','attention','blocked','neutral'] as const)(
    'keeps the %s tone understandable in both direction and theme wrappers',
    tone => {
      for (const dir of ['rtl','ltr'] as const) {
        for (const theme of ['light','dark'] as const) {
          const html = renderToStaticMarkup(
            <div dir={dir} className={theme === 'dark' ? 'dark' : undefined}>
              <OperationStatus tone={tone} label="حالة العملية" description="تفاصيل الحالة" />
            </div>,
          )
          expect(html).toContain(`dir="${dir}"`)
          expect(html).toContain('data-tone="' + tone + '"')
          expect(html).toContain('حالة العملية')
          expect(html).toContain('تفاصيل الحالة')
          expect(html).toContain('text-start')
          expect(html).toContain('break-words')
        }
      }
    },
  )

  it('exposes the recipient search and removal controls with native keyboard semantics', () => {
    const html = renderToStaticMarkup(
      <AgentTaskMultiContactPicker
        selectedContactIds={['contact-12345678']}
        onChange={() => undefined}
        coverageRequestId="coverage-123"
      />,
    )
    expect(html).toContain('aria-label="البحث عن أرقام لإضافتها للمهمة"')
    expect(html).toContain('aria-label="الأرقام المختارة للمهمة"')
    expect(html).toContain('aria-label="إزالة المستهدف 1"')
    expect(html).toContain('type="button"')
    expect(html).toContain('سجل التغطية فقط؛ لا يثبت إذن الإرسال.')
  })
})
