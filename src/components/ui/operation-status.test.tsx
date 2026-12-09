import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OperationStatus } from './operation-status'

describe('SOF-105 shared status semantics', () => {
  it('shows localized state and description without relying on color', () => {
    const html = renderToStaticMarkup(React.createElement(OperationStatus,{
      tone:'blocked',label:'متوقف',description:'تشغيل العامل غير مصرح به',
    }))
    expect(html).toContain('متوقف')
    expect(html).toContain('تشغيل العامل غير مصرح به')
    expect(html).toContain('data-tone="blocked"')
    expect(html).not.toContain('role="status"')
  })
  it('uses polite status semantics only when requested', () => {
    const html = renderToStaticMarkup(React.createElement(OperationStatus,{
      tone:'attention',label:'Awaiting verification',announce:true,
    }))
    expect(html).toContain('role="status"')
    expect(html).toContain('Awaiting verification')
  })
})
