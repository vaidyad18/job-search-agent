import { useState } from 'react';
import { Link } from 'react-router';
import { ExternalLink, ListChecks, Pencil, Trash2 } from 'lucide-react';
import Modal from '../shared/Modal.jsx';
import JobForm, { jobToForm, formToJob } from '../shared/JobForm.jsx';
import { fieldErrors } from '../shared/FormFields.jsx';
import { AsyncBoundary, Badge, Button } from '../ui/index.jsx';
import { ApplicationStatusBadge } from '../shared/StatusBadge.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useToast } from '../../context/ToastContext.jsx';
import { jobsApi } from '../../api/jobs.js';
import { jobFeedApi } from '../../api/jobFeed.js';
import { formatDate } from '../../lib/format.js';
import { discoveryFacts } from '../../lib/jobDiscovery.js';
import { MatchExplanation } from './MatchDetails.jsx';
import { actionMessage, employmentLabel, experienceLabel, feedActionsFor, feedErrorMessage, saveJobEdits, sourceLabel, workModeLabel } from '../../lib/jobFeed.js';

const LABELS = { save: 'Save', unsave: 'Unsave', track: 'Track this job', dismiss: 'Dismiss', restore: 'Restore' };

function Facts({ job, discovery }) {
  const found = discoveryFacts(discovery);
  const rows = [
    ['Location', job.location],
    ['Work mode', workModeLabel(job.workplace_type)],
    ['Employment', employmentLabel(job.employment_type)],
    ['Experience', experienceLabel(job)],
    ['Source', found ? `Found on ${(discovery.found_on?.length > 1 ? discovery.found_on.map((f) => `${f.platform_label} · ${f.source_company}`) : [found.via]).join(', ')}` : sourceLabel(job)],
    ['Discovered', formatDate(job.created_at)],
    ...(found ? [['Posted', found.posted], ['Last seen on the board', found.lastSeen]] : []),
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      {rows.map(([label, v]) => (
        <div key={label}>
          <dt className="text-xs text-zinc-500">{label}</dt>
          <dd className={v ? '' : 'text-zinc-400'}>{v || 'Not stated'}</dd>
        </div>
      ))}
      {found && found.reasons.length > 0 && (
        <div className="col-span-2 sm:col-span-3">
          <dt className="text-xs text-zinc-500">Why it matched your preferences</dt>
          <dd>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {found.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * Full job details for the feed: every stored detail and the full description, feed actions, manual correction
 * (the existing PATCH /api/jobs/:id) and deletion of untracked jobs (the existing DELETE /api/jobs/:id).
 */
export default function JobDetailsPanel({ jobId, discovery = null, onClose, onChanged, onDeleted }) {
  const toast = useToast();
  const state = useAsync(() => jobsApi.get(jobId), [jobId]);
  // The relevance explanation is optional: if it fails to load, the rest of the panel still works.
  const matchState = useAsync(() => jobFeedApi.match(jobId).catch(() => null), [jobId]);
  const [busy, setBusy] = useState(null);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});

  async function run(action) {
    setBusy(action);
    try {
      const updated = await jobFeedApi.action(jobId, action);
      state.setData(updated);
      onChanged?.(updated);
      toast.success(actionMessage(action));
    } catch (err) {
      toast.error(feedErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function saveEdits() {
    setBusy('edit');
    setErrors({});
    try {
      // Edited details can change the score: fetch it now so the panel and the card never show a stale one. If that
      // fails, the card drops its score rather than keep an outdated one (the next feed load brings it back).
      const { updated, match, matchResponse } = await saveJobEdits(jobId, formToJob(form), { update: jobsApi.update, match: jobFeedApi.match });
      state.setData(updated);
      matchState.setData(matchResponse);
      onChanged?.(updated, { match });
      setForm(null);
      toast.success('Job details updated');
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(err.code === 'DUPLICATE_JOB' ? 'Another job already has this URL' : err.message);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm('Delete this job from your feed? This cannot be undone.')) return;
    setBusy('delete');
    try {
      await jobsApi.remove(jobId);
      toast.success('Job deleted');
      onDeleted?.(jobId);
    } catch (err) {
      toast.error(err.message);
      setBusy(null);
    }
  }

  const job = state.data;
  const tracked = job?.application_id != null;
  return (
    <Modal open onClose={onClose} size="lg" title={job ? job.title : 'Job details'} description={job ? job.company_name : null}>
      <AsyncBoundary state={state}>
        {(j) =>
          form ? (
            <div className="space-y-4">
              <JobForm values={form} errors={errors} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} />
              <div className="flex justify-end gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <Button variant="secondary" onClick={() => (setForm(null), setErrors({}))}>
                  Cancel
                </Button>
                <Button onClick={saveEdits} loading={busy === 'edit'}>
                  Save changes
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                {tracked ? (
                  <>
                    <Badge tone="indigo">Tracked</Badge>
                    <ApplicationStatusBadge status={j.application_status} />
                  </>
                ) : (
                  <Badge tone={j.feed_status === 'saved' ? 'green' : j.feed_status === 'dismissed' ? 'gray' : 'blue'}>{j.feed_status === 'new' ? 'New' : j.feed_status === 'saved' ? 'Saved' : 'Dismissed'}</Badge>
                )}
                {j.job_url && (
                  <a href={j.job_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline dark:text-indigo-400">
                    Open original posting <ExternalLink className="size-3.5" />
                  </a>
                )}
              </div>
              <Facts job={j} discovery={discovery} />
              {matchState.data?.match && <MatchExplanation match={matchState.data.match} />}
              {j.required_skills?.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-zinc-500">Skills:</span>
                  {j.required_skills.map((s) => (
                    <Badge key={s} tone="indigo">
                      {s}
                    </Badge>
                  ))}
                </div>
              )}
              <section>
                <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">Job description</h3>
                {j.description ? (
                  <div className="max-h-96 overflow-y-auto rounded-lg border border-zinc-200 p-3 text-sm whitespace-pre-wrap dark:border-zinc-800">{j.description}</div>
                ) : (
                  <p className="text-sm text-zinc-400">No description saved. Use “Edit details” to paste it.</p>
                )}
              </section>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                <div className="flex flex-wrap gap-2">
                  {feedActionsFor(j).map((a) =>
                    a === 'open_tracker' ? (
                      <Link key={a} to={`/jobs/${j.id}`}>
                        <Button icon={ListChecks}>Open in tracker</Button>
                      </Link>
                    ) : (
                      <Button key={a} variant={a === 'track' ? 'primary' : 'secondary'} loading={busy === a} disabled={!!busy && busy !== a} onClick={() => run(a)}>
                        {LABELS[a]}
                      </Button>
                    )
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="ghost" icon={Pencil} onClick={() => setForm(jobToForm(j))}>
                    Edit details
                  </Button>
                  {!tracked && (
                    <Button variant="ghost" icon={Trash2} loading={busy === 'delete'} onClick={remove}>
                      Delete
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )
        }
      </AsyncBoundary>
    </Modal>
  );
}
