import { Copy, ExternalLink, Check } from 'lucide-react';
import { Button } from '../../components/ui/index.jsx';
import { useClipboard } from '../../hooks/useClipboard.js';
import { outreachApi } from '../../api/outreach.js';
import { useToast } from '../../context/ToastContext.jsx';

/** Manual assist only: copy the message, open the profile in a new tab, then record that you sent it. Nothing is automated on LinkedIn. */
export default function LinkedInPanel({ o, onChange }) {
  const toast = useToast();
  const { copy, copied } = useClipboard();
  if (o.status !== 'approved') return null;

  async function markSent() {
    try {
      onChange(await outreachApi.setStatus(o.id, 'sent'));
      toast.success('Marked as sent — follow-up scheduled');
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <ol className="list-decimal space-y-1 pl-5 text-zinc-600 dark:text-zinc-400">
        <li>Copy the message.</li>
        <li>Open their profile and {o.message_type === 'linkedin_connection' ? 'click Connect → Add a note' : 'click Message'}, then paste it.</li>
        <li>Come back and mark it as sent.</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={copied ? Check : Copy} onClick={() => copy(o.body)}>
          {copied ? 'Copied' : 'Copy message'}
        </Button>
        {o.contact_linkedin_url ? (
          <a href={o.contact_linkedin_url} target="_blank" rel="noopener noreferrer">
            <Button variant="secondary" icon={ExternalLink}>
              Open LinkedIn profile
            </Button>
          </a>
        ) : (
          <span className="self-center text-xs text-amber-700 dark:text-amber-400">No LinkedIn URL on this contact — add one on the contact page.</span>
        )}
        <Button icon={Check} onClick={markSent}>
          I sent it
        </Button>
      </div>
    </div>
  );
}
