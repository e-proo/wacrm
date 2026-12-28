export type CoverageSelectionStatus = { eligible: boolean; reason?: string }

/** Coverage history is advisory, not recipient consent or send permission. */
export function coverageSelectionPresentation(checking: boolean, value?: CoverageSelectionStatus) {
  if (checking) return {tone:'neutral',label:'جارٍ فحص السجل'} as const
  if (!value) return {tone:'neutral',label:'لم يُتحقق من السجل'} as const
  if (value.eligible) return {tone:'positive',label:'سجل تغطية مطابق'} as const
  if (value.reason === 'contact_not_found') return {tone:'blocked',label:'جهة الاتصال غير متاحة'} as const
  if (value.reason === 'requester_contact') return {tone:'blocked',label:'صاحب الطلب ليس مستهدفًا صالحًا'} as const
  if (value.reason === 'not_eligible_supplier') return {tone:'neutral',label:'لا يوجد سجل تغطية مطابق'} as const
  return {tone:'neutral',label:'حالة السجل غير مؤكدة'} as const
}
