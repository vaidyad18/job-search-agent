import { describe, it, expect, afterEach } from 'vitest';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { search, __setSearchConfigured, __setSearchProvider } from '../src/integrations/search/index.js';
import { extractContactDetails } from '../src/services/profile/resumeParser.js';

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  __setSearchProvider(null);
  __setSearchConfigured(null);
});

describe('regression: search.query forwards options to the provider', () => {
  function tavilyFake() {
    const bodies = [];
    const fn = async (url, opts = {}) => {
      if (url !== 'https://api.tavily.com/search') return new Response('nf', { status: 404 });
      const body = JSON.parse(opts.body);
      bodies.push(body);
      return json({ results: [{ title: 'Acme team', url: 'https://acme.com/team', content: 'snippet', raw_content: 'Full page text: jane@acme.com' }] });
    };
    fn.bodies = bodies;
    return fn;
  }

  it('passes raw:true through to Tavily (include_raw_content) and returns page content', async () => {
    const fake = tavilyFake();
    __setHttpTestDoubles({ fetch: fake, resolve: async () => ['93.184.216.34'] });
    __setSearchProvider('tavily');
    __setSearchConfigured(true);

    const [r] = await search.query('"Acme" email', { num: 3, raw: true });
    expect(fake.bodies[0]).toMatchObject({ max_results: 3, include_raw_content: true });
    expect(r.content).toBe('Full page text: jane@acme.com');

    await search.query('"Acme" email', { num: 3 });
    expect(fake.bodies[1].include_raw_content).toBeUndefined();
  });

  it('search.many forwards raw as well', async () => {
    const fake = tavilyFake();
    __setHttpTestDoubles({ fetch: fake, resolve: async () => ['93.184.216.34'] });
    __setSearchProvider('tavily');
    __setSearchConfigured(true);
    const { results } = await search.many(['q1', 'q2'], { num: 2, raw: true, limit: 2 });
    expect(fake.bodies.map((b) => b.include_raw_content)).toEqual([true, true]);
    expect(results[0].items[0].content).toContain('jane@acme.com');
  });
});

describe('regression: resume contact extraction has no regex state between calls', () => {
  const text = 'Jane Doe · jane@janedoe.dev · linkedin.com/in/jane-doe · github.com/janedoe · janedoe.dev';

  it('gives identical results on repeated calls', () => {
    const first = extractContactDetails(text);
    for (let i = 0; i < 5; i++) expect(extractContactDetails(text)).toEqual(first);
  });

  it('does not list the domain of an email address as a website link', () => {
    const d = extractContactDetails('Contact: jane@portfolio.dev | github.com/jane');
    expect(d.email).toBe('jane@portfolio.dev');
    expect(d.links.map((l) => l.url)).toEqual(['https://github.com/jane']);
  });

  it('still finds a real website next to an email on the same domain', () => {
    const d = extractContactDetails(text);
    expect(d.email).toBe('jane@janedoe.dev');
    expect(d.links.map((l) => l.label)).toEqual(['LinkedIn', 'GitHub', 'Website']);
    expect(d.links.at(-1).url).toBe('https://janedoe.dev');
  });
});
