import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import PageHeader from '../components/layout/PageHeader.jsx';
import { AsyncBoundary, Button, Skeleton } from '../components/ui/index.jsx';
import DiscoveryOverview from '../components/discovery/DiscoveryOverview.jsx';
import SourceList from '../components/discovery/SourceList.jsx';
import SourceForm from '../components/discovery/SourceForm.jsx';
import SourceHistory from '../components/discovery/SourceHistory.jsx';
import DiscoveryPreferencesCard from '../components/discovery/DiscoveryPreferencesCard.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { useToast } from '../context/ToastContext.jsx';
import { jobDiscoveryApi } from '../api/jobDiscovery.js';
import { discoveryErrorMessage, queuedMessage } from '../lib/jobDiscovery.js';

/**
 * Automated job discovery: the public job boards you follow, their health and history, preferences and manual runs.
 * Discovered jobs land in the Job Feed's New tab. Discovery never sends email or starts outreach.
 */
export default function JobDiscoveryPage() {
  const toast = useToast();
  const state = useAsync(async () => {
    const [status, sources] = await Promise.all([jobDiscoveryApi.status(), jobDiscoveryApi.sources()]);
    return { status, sources };
  }, []);
  const [busy, setBusy] = useState(null);
  const [runningAll, setRunningAll] = useState(false);
  const [history, setHistory] = useState(null);

  async function act(source, action) {
    if (action === 'history') return setHistory(source);
    if (action === 'delete' && !window.confirm(`Stop following ${source.company_name}'s board? Jobs it already found stay in your Job Feed.`)) return;
    setBusy({ id: source.id, action });
    try {
      if (action === 'run') toast.success(queuedMessage(await jobDiscoveryApi.runSource(source.id), `${source.company_name} discovery`));
      else if (action === 'retry') toast.success(queuedMessage(await jobDiscoveryApi.retrySource(source.id), `Retry of ${source.company_name}`));
      else if (action === 'enable' || action === 'disable') {
        await jobDiscoveryApi.setEnabled(source.id, action === 'enable');
        toast.success(`${source.company_name} turned ${action === 'enable' ? 'on' : 'off'}`);
      } else if (action === 'delete') {
        await jobDiscoveryApi.deleteSource(source.id);
        toast.success(`Stopped following ${source.company_name}`);
      }
      state.reload();
    } catch (err) {
      toast.error(discoveryErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function runAll() {
    setRunningAll(true);
    try {
      toast.success(queuedMessage(await jobDiscoveryApi.runAll()));
      state.reload();
    } catch (err) {
      toast.error(discoveryErrorMessage(err));
    } finally {
      setRunningAll(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Job discovery"
        description="Follow companies' public Greenhouse, Lever and Ashby job boards. Matching jobs appear in your Job Feed under New."
        actions={
          <Button variant="secondary" icon={RefreshCw} onClick={state.reload} loading={state.loading && state.data !== undefined}>
            Refresh
          </Button>
        }
      >
        <Link to="/feed" className="mb-2 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
          <ArrowLeft className="size-4" /> Job Feed
        </Link>
      </PageHeader>
      <div className="space-y-6">
        {state.loading && state.data === undefined ? (
          <div className="space-y-3" aria-label="Loading discovery">
            <Skeleton className="h-16" />
            <Skeleton className="h-32" />
          </div>
        ) : (
          <AsyncBoundary state={state}>
            {({ status, sources }) => (
              <>
                <DiscoveryOverview status={status} running={runningAll} onRunAll={runAll} />
                <section className="space-y-3" aria-labelledby="boards-heading">
                  <h2 id="boards-heading" className="text-base font-semibold">
                    Job boards
                  </h2>
                  <SourceForm
                    onAdded={(s) => {
                      toast.success(`Following ${s.company_name} on ${s.platform_label}`);
                      state.reload();
                    }}
                  />
                  <SourceList sources={sources} queuedIds={status.queued?.source_ids || []} busy={busy} onAction={act} />
                </section>
              </>
            )}
          </AsyncBoundary>
        )}
        <DiscoveryPreferencesCard onSaved={() => state.reload()} />
      </div>
      {history && <SourceHistory source={history} onClose={() => setHistory(null)} />}
    </>
  );
}
