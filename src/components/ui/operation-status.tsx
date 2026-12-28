import { Badge } from './badge'
import { cn } from '@/lib/utils'

export type OperationStatusTone = 'positive' | 'attention' | 'blocked' | 'neutral'

const variants = {
  positive: 'secondary',
  attention: 'outline',
  blocked: 'destructive',
  neutral: 'outline',
} as const

/** SOF-105 shared status primitive. Label and description are localized by
 * the caller; tone is never the sole indication of state. No interactive
 * semantics or live announcement unless explicitly requested by the caller.
 */
export function OperationStatus({tone, label, description, announce = false, className}: {
  tone: OperationStatusTone
  label: string
  description?: string
  announce?: boolean
  className?: string
}) {
  return (
    <div data-slot="operation-status" data-tone={tone}
      role={announce ? 'status' : undefined}
      aria-atomic={announce ? 'true' : undefined}
      className={cn('flex min-w-0 flex-col items-start gap-1 text-start',className)}>
      <Badge variant={variants[tone]} className="h-auto max-w-full whitespace-normal break-words">
        {label}
      </Badge>
      {description ? <p className="text-xs text-muted-foreground break-words">{description}</p> : null}
    </div>
  )
}
