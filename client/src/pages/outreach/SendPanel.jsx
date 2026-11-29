import { Card, CardHeader } from '../../components/ui/index.jsx';

/** Sending / manual-send actions. Gmail sending arrives in Milestone 6, LinkedIn assist in Milestone 7. */
export default function SendPanel({ outreach }) {
  if (outreach.status !== 'approved') return null;
  return (
    <Card>
      <CardHeader title="Send" />
      <p className="p-5 text-sm text-zinc-500">Approved. {outreach.channel === 'email' ? 'Gmail sending' : 'LinkedIn copy & open'} is not built yet.</p>
    </Card>
  );
}
