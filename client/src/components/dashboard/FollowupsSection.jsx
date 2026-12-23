import { useState } from 'react';
import { Link } from 'react-router';
import { SectionHeader } from './shared.jsx';
import FollowupEditor from '../shared/FollowupEditor.jsx';
import FollowupBoard from '../followups/FollowupBoard.jsx';
import { notifyFollowupsChanged } from '../../lib/followups.js';

/**
 * D. Follow-ups (M8.2): the same sections as the Follow-ups page. Opening one shows the existing editor: preview, edit,
 * generate, approve, send after confirmation, complete or skip. Nothing is ever sent automatically.
 */
export default function FollowupsSection({ onChanged }) {
  const [openId, setOpenId] = useState(null);
  const changed = () => {
    notifyFollowupsChanged();
    onChanged?.();
  };
  return (
    <>
      <SectionHeader
        title="Follow-ups"
        description="Reminders only. Review each follow-up yourself. Nothing is sent automatically."
        action={
          <Link to="/followups" className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
            Open the full list
          </Link>
        }
      />
      <FollowupBoard onOpen={setOpenId} />
      {openId && <FollowupEditor id={openId} onClose={() => setOpenId(null)} onChanged={changed} />}
    </>
  );
}
