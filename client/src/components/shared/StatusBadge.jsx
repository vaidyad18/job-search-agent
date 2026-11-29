import { Badge } from '../ui/index.jsx';
import { APPLICATION_STATUSES } from '../../lib/constants.js';

export function ApplicationStatusBadge({ status }) {
  const s = APPLICATION_STATUSES.find((x) => x.value === status);
  return <Badge tone={s?.tone}>{s?.label ?? status}</Badge>;
}
