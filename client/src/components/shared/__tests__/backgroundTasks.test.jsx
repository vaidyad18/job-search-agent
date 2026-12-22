import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const calls = [];
vi.mock('../../../api/client.js', () => ({
  http: {
    get: vi.fn((url, cfg) => (calls.push(['get', url, cfg?.params]), Promise.resolve({ data: url === '/tasks' ? [] : {} }))),
    post: vi.fn((url, body) => (calls.push(['post', url, body]), Promise.resolve({ data: { id: 1 } }))),
  },
  unwrap: (p) => p.then((r) => r.data),
}));

const { tasksApi } = await import('../../../api/tasks.js');
const { default: BackgroundTasksCard } = await import('../BackgroundTasksCard.jsx');
const { ToastProvider } = await import('../../../context/ToastContext.jsx');

beforeEach(() => (calls.length = 0));

describe('background tasks client', () => {
  it('calls the task endpoints', async () => {
    await tasksApi.summary();
    await tasksApi.list({ limit: 8 });
    await tasksApi.enqueue('ai_health_check');
    await tasksApi.retry(7);
    expect(calls).toEqual([
      ['get', '/tasks/summary', undefined],
      ['get', '/tasks', { limit: 8 }],
      ['post', '/tasks', { type: 'ai_health_check', payload: undefined }],
      ['post', '/tasks/7/retry', undefined],
    ]);
  });

  it('renders the card and states that tasks never send email', () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <BackgroundTasksCard />
      </ToastProvider>
    );
    expect(html).toContain('Background tasks');
    expect(html).toContain('never send email');
  });
});
