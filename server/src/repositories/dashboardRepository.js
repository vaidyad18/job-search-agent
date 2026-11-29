import { getDb } from '../db/connection.js';

const count = async (q) => Number((await q.count({ n: '*' }).first()).n);

export const dashboardRepository = {
  async summaryCounts(db = getDb()) {
    const [jobs, applications, applied, contacts, emailsSent, linkedinSent, replies, interviews, offers, followupsDue, recruitersContacted] =
      await Promise.all([
        count(db('jobs')),
        count(db('applications')),
        count(db('applications').whereNot('status', 'saved')),
        count(db('contacts').whereNot('review_status', 'rejected')),
        count(db('email_messages').where('status', 'sent')),
        count(db('outreach').where('channel', 'linkedin').whereIn('status', ['sent', 'replied', 'no_response', 'unsuccessful'])),
        count(db('outreach').where('status', 'replied')),
        count(db('interviews')),
        count(db('applications').where('status', 'offer')),
        count(db('followups').whereIn('status', ['pending', 'drafted', 'approved']).where('due_date', '<=', db.raw("date('now','localtime')"))),
        db('outreach as o')
          .join('contacts as c', 'c.id', 'o.contact_id')
          .whereIn('c.role_category', ['recruiter', 'talent_acquisition'])
          .whereIn('o.status', ['sent', 'replied', 'no_response', 'unsuccessful'])
          .countDistinct({ n: 'o.contact_id' })
          .first()
          .then((r) => Number(r.n)),
      ]);
    return { jobs, applications, applied, contacts, emailsSent, linkedinSent, replies, interviews, offers, followupsDue, recruitersContacted };
  },
};
