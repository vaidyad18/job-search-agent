import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Mail } from 'lucide-react';
import { AsyncBoundary, Badge, Button, Card, CardHeader } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { gmailApi } from '../../api/gmail.js';
import { useToast } from '../../context/ToastContext.jsx';
import { formatDate } from '../../lib/format.js';
import EnableReplyDetectionDialog from '../replies/EnableReplyDetectionDialog.jsx';

export default function GmailCard() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const state = useAsync(() => gmailApi.status(), []);
  const [busy, setBusy] = useState(false);
  const [enabling, setEnabling] = useState(false);

  useEffect(() => {
    const g = params.get('gmail');
    if (!g) return;
    if (g === 'connected') toast.success('Gmail connected');
    else toast.error(params.get('reason') || 'Could not connect Gmail');
    // Remove only the OAuth result, so other URL state (e.g. the open settings panel) is kept.
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete('gmail');
        next.delete('reason');
        return next;
      },
      { replace: true }
    );
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function connect() {
    setBusy(true);
    try {
      const { url } = await gmailApi.start();
      window.location.assign(url);
    } catch (err) {
      toast.error(err.message);
      setBusy(false);
    }
  }
  async function disconnect() {
    if (!confirm('Disconnect Gmail? The app will no longer be able to send email.')) return;
    await gmailApi.disconnect();
    state.reload();
  }

  return (
    <Card>
      <CardHeader title="Gmail" description="Send approved emails from your own Gmail account. Permission: send email. Optional: reply detection (message metadata, never message text)." action={<Mail className="size-4 text-zinc-400" />} />
      <div className="p-5 text-sm">
        <AsyncBoundary state={state}>
          {(s) =>
            !s.configured ? (
              <p className="text-zinc-600 dark:text-zinc-400">
                Google OAuth isn't configured. Follow <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">docs/GMAIL_SETUP.md</code> to create OAuth credentials, add them to{' '}
                <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">.env</code> and restart the server.
              </p>
            ) : s.connected ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{s.account_email || 'Connected account'}</span>
                    <Badge tone="green">Connected</Badge>
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-500">
                    Since {formatDate(s.connected_at)} · {s.sent_today}/{s.daily_limit} emails sent today
                  </div>
                  <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                    {s.can_read_replies ? (
                      'Reply detection: on (message metadata of the threads you sent; never message text).'
                    ) : (
                      <>
                        Reply detection: off (send-only permission).{' '}
                        <button type="button" onClick={() => setEnabling(true)} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                          Enable reply detection
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <Button variant="secondary" onClick={disconnect}>
                  Disconnect
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-zinc-600 dark:text-zinc-400">Not connected.</span>
                <Button onClick={connect} loading={busy}>
                  Connect Gmail
                </Button>
              </div>
            )
          }
        </AsyncBoundary>
      </div>
      <EnableReplyDetectionDialog open={enabling} onClose={() => setEnabling(false)} />
    </Card>
  );
}
