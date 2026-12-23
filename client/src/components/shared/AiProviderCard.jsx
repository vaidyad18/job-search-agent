import { Cpu } from 'lucide-react';
import { AsyncBoundary, Badge, Button, Card, CardHeader } from '../ui/index.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { systemApi } from '../../api/system.js';

const code = 'rounded bg-zinc-100 px-1 dark:bg-zinc-800';

function StatusBadge({ h }) {
  if (h.provider === 'none') return <Badge tone="gray">Off</Badge>;
  if (h.reachable && h.model_available) return <Badge tone="green">Ready</Badge>;
  if (h.reachable) return <Badge tone="amber">Model missing</Badge>;
  return <Badge tone="red">Unavailable</Badge>;
}

/** AI provider status from GET /api/system/ai/health. Configuration itself lives in .env. */
export default function AiProviderCard() {
  const state = useAsync(() => systemApi.aiHealth(), []);
  return (
    <Card>
      <CardHeader
        title="AI provider"
        description="Configured in .env (AI_PROVIDER, OLLAMA_MODEL…). Local Ollama keeps your data on this computer."
        action={<Cpu className="size-4 text-zinc-400" />}
      />
      <div className="space-y-3 p-5 text-sm">
        <AsyncBoundary state={state}>
          {(h) => (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium">
                      {h.provider === 'none' ? 'AI turned off on this server' : `${h.provider} · ${h.model}`}
                    </span>
                    <StatusBadge h={h} />
                    {h.provider !== 'none' && <Badge tone={h.local ? 'indigo' : 'gray'}>{h.local ? 'Local' : 'Cloud'}</Badge>}
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-500">
                    {h.base_url ? `${h.base_url} · ` : ''}
                    {h.provider === 'none' ? 'Nothing is sent to any AI service.' : h.local ? 'No data-sharing consent needed.' : 'Needs "Allow sending profile and resume data to a cloud AI provider" for profile-based features.'}
                  </div>
                </div>
                <Button variant="secondary" onClick={state.reload} loading={state.loading}>
                  Check again
                </Button>
              </div>
              {h.error && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                  {h.error}
                  {h.provider === 'ollama' && !h.reachable && (
                    <>
                      {' '}
                      Install Ollama from ollama.com, then run <code className={code}>ollama serve</code> (or open the Ollama app).
                    </>
                  )}
                </p>
              )}
              {h.provider === 'ollama' && h.embed_model && (
                <div className="text-xs text-zinc-500">
                  Embedding model (used by future job matching): {h.embed_model} — {h.embed_model_available ? 'installed' : h.reachable ? <>not installed (<code className={code}>ollama pull {h.embed_model}</code>)</> : 'unknown'}
                </div>
              )}
              <div className="text-xs text-zinc-500">
                Fallback:{' '}
                {h.fallback
                  ? `${h.fallback.provider} (${h.fallback.model}) — ${h.fallback.configured ? 'used only if the primary is unavailable and cloud data sharing is allowed below' : 'not configured (missing API key)'}`
                  : 'none (set AI_FALLBACK=gemini to enable)'}
              </div>
            </>
          )}
        </AsyncBoundary>
      </div>
    </Card>
  );
}
