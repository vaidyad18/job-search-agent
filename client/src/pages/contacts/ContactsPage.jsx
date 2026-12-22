import { useState } from 'react';
import { Search, Users } from 'lucide-react';
import PageHeader from '../../components/layout/PageHeader.jsx';
import { AsyncBoundary, Card, EmptyState } from '../../components/ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useDebounced } from '../../hooks/useDebounced.js';
import { contactsApi } from '../../api/contacts.js';
import { reviewOne } from '../../lib/peopleReview.js';
import { useAcknowledgement } from '../../components/contacts/AcknowledgeDialog.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { REVIEW } from '../../lib/constants.js';
import ContactRow from './ContactRow.jsx';

export default function ContactsPage() {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [review, setReview] = useState('');
  const q = useDebounced(search);
  const state = useAsync(() => contactsApi.list({ search: q, review_status: review }), [q, review]);

  const ack = useAcknowledgement();
  async function onReview(c, status) {
    try {
      const updated = await reviewOne(contactsApi, c, status, ack.confirm);
      if (updated) state.setData((list) => list.map((x) => (x.id === c.id ? { ...x, ...updated } : x)));
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <>
      <PageHeader title="Contacts" description="Everyone you've discovered or added, across companies. Add contacts from a job's Discover page." />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute top-2.5 left-3 size-4 text-zinc-400" />
          <input className="input pl-9" placeholder="Search name, title or company" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="input w-auto" value={review} onChange={(e) => setReview(e.target.value)} aria-label="Review filter">
          <option value="">All</option>
          {Object.entries(REVIEW).map(([v, r]) => (
            <option key={v} value={v}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <Card>
        <AsyncBoundary state={state}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState icon={Users} title="No contacts" description="Open a job and use “Find contacts”." />
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {list.map((c) => (
                  <ContactRow key={c.id} contact={{ ...c, designation: [c.designation, c.company_name].filter(Boolean).join(' at ') }} onReview={onReview} showScores={false} />
                ))}
              </ul>
            )
          }
        </AsyncBoundary>
      </Card>
      {ack.dialog}
    </>
  );
}
