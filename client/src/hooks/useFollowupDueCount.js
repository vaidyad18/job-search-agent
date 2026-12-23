import { useCallback, useEffect, useState } from 'react';
import { followupsApi } from '../api/followups.js';
import { FOLLOWUPS_CHANGED, browserTimeZone, dueCount } from '../lib/followups.js';

/**
 * M8.2 reminder badge: follow-ups overdue or due today, in your time zone. Read from the database when the app opens,
 * when you come back to the window, and after any follow-up change. No polling, no background job, no notifications.
 */
export function useFollowupDueCount(api = followupsApi) {
  const [count, setCount] = useState(0);
  const refresh = useCallback(async () => {
    try {
      setCount(dueCount(await api.summary({ tz: browserTimeZone() })));
    } catch {
      /* the badge is a hint; leave it as it was */
    }
  }, [api]);
  useEffect(() => {
    refresh();
    window.addEventListener(FOLLOWUPS_CHANGED, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(FOLLOWUPS_CHANGED, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  return count;
}
