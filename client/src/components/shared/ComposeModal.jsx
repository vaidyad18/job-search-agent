import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Sparkles } from 'lucide-react';
import { Button, Field } from '../ui/index.jsx';
import Modal from './Modal.jsx';
import { outreachApi } from '../../api/outreach.js';
import { useToast } from '../../context/ToastContext.jsx';
import { CHANNELS, MESSAGE_TYPES, TONES, suggestType } from '../../lib/constants.js';

/** Pick channel / type / tone and generate the first AI draft for a job + contact. */
export default function ComposeModal({ open, onClose, job, contact, defaultTone = 'professional' }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [channel, setChannel] = useState('email');
  const [type, setType] = useState('recruiter_outreach');
  const [tone, setTone] = useState(defaultTone);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !contact) return;
    const ch = contact.email ? 'email' : 'linkedin';
    setChannel(ch);
    setType(suggestType(contact.role_category, ch));
    setInstructions('');
  }, [open, contact]);

  const types = MESSAGE_TYPES.filter((t) => t.channels.includes(channel));
  async function generate() {
    setBusy(true);
    try {
      const o = await outreachApi.generate({ job_id: job.id, contact_id: contact.id, channel, message_type: type, tone, instructions: instructions || null });
      navigate(`/outreach/${o.id}`);
    } catch (err) {
      if (err.code === 'DUPLICATE_OUTREACH') {
        toast.error('A message for this person and channel already exists — opening it');
        navigate(`/outreach/${err.details.outreach_id}`);
      } else toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!contact) return null;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Write to ${contact.full_name}`}
      description={`${job.title} at ${job.company_name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Sparkles} loading={busy} onClick={generate}>
            Generate draft
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Channel">
            <select
              className="input"
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                setType(suggestType(contact.role_category, e.target.value));
              }}
            >
              {CHANNELS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Tone">
            <select className="input" value={tone} onChange={(e) => setTone(e.target.value)}>
              {TONES.map((t) => (
                <option key={t} value={t}>
                  {t[0].toUpperCase() + t.slice(1)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Message type">
          <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
            {types.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Extra instructions (optional)" hint="e.g. “mention my payments project”. The AI still only uses facts from your profile.">
          <input className="input" value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={500} />
        </Field>
        {channel === 'email' && !contact.can_email && (
          <p className="rounded-md bg-amber-50 p-2.5 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            You can draft this, but it can't be sent yet: {contact.email_block_reason}.
          </p>
        )}
        <p className="text-xs text-zinc-500">Your profile, the job description and this contact's public details are sent to the AI provider.</p>
      </div>
    </Modal>
  );
}
