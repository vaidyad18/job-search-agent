import { useCallback, useEffect, useRef, useState } from 'react';
import { gmailApi } from '../api/gmail.js';
import { repliesApi } from '../api/replies.js';
import { notifyRepliesChanged } from '../lib/replies.js';

/**
 * M8.3: Gmail and reply-check status, plus the on-open check: when this mounts (dashboard, contact page) and detection is
 * on, it asks the server to check if the last check is more than 15 minutes old (the server decides). No polling.
 */
export function useReplyDetection({ autoCheck = true } = {}) {
  const [gmail, setGmail] = useState(null);
  const [sync, setSync] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const started = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const g = await gmailApi.status();
      setGmail(g);
      setSync(g.can_read_replies ? await repliesApi.syncStatus() : null);
    } catch {
      /* the panel shows what it has */
    }
  }, []);

  const check = useCallback(
    async (trigger = 'manual') => {
      setChecking(true);
      setError(null);
      try {
        const r = await repliesApi.sync(trigger);
        if (r.ran && (trigger === 'manual' || r.run?.replies_found || r.run?.needs_review)) notifyRepliesChanged();
      } catch (err) {
        if (trigger === 'manual') setError(err.message);
      } finally {
        setChecking(false);
        await refresh();
      }
    },
    [refresh]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);
  useEffect(() => {
    if (autoCheck && gmail?.can_read_replies && !started.current) {
      started.current = true;
      check('on_open');
    }
  }, [autoCheck, gmail?.can_read_replies, check]);

  return { gmail, sync, checking, error, check, refresh };
}
