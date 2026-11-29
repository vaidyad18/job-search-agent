/**
 * MOCK provider — for automated tests only. Returns queued responses; never used unless AI_PROVIDER=mock.
 * Output is not real AI output and must never be presented as such.
 */
export function createMockProvider() {
  const queue = [];
  const calls = [];
  return {
    name: 'mock',
    model: 'mock',
    configured: true,
    calls,
    enqueue(response) {
      queue.push(response);
    },
    reset() {
      queue.length = 0;
      calls.length = 0;
    },
    async generate(req) {
      calls.push(req);
      if (!queue.length) throw new Error('Mock AI provider: no queued response');
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return { text: typeof next === 'string' ? next : JSON.stringify(next), usage: {}, model: 'mock' };
    },
  };
}
