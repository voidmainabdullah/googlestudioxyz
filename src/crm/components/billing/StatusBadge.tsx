import { Badge } from '#/components/ui/misc'
import { STATUS_COLOR, statusLabel } from '../../billing/math'

export function StatusBadge({ status }: { status: string }) {
  return <Badge color={STATUS_COLOR[status] ?? '#9aa0a6'}>{statusLabel(status)}</Badge>
}
