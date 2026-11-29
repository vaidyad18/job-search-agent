import { describe, it, expect } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { encrypt, decrypt } from '../src/utils/crypto.js';
import { normalizeCompanyName, normalizeLinkedInProfile, normalizeUrl } from '../src/utils/normalize.js';

describe('foundation', () => {
  it('health check works', async () => {
    const res = await api.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('rejects non-local Host headers', async () => {
    const res = await api.raw().get('/api/health').set('Host', 'evil.example.com');
    expect(res.status).toBe(403);
  });

  it('rejects writes without CSRF header', async () => {
    const res = await api.raw().patch('/api/settings').send({ daily_send_limit: 5 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_REJECTED');
  });

  it('returns 404 JSON for unknown routes', async () => {
    const res = await api.get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('settings: defaults, update, validation', async () => {
    let res = await api.get('/api/settings');
    expect(res.body.daily_send_limit).toBe(10);
    expect(res.body.followup_interval_days).toBe(5);
    res = await api.patch('/api/settings').send({ daily_send_limit: 15 });
    expect(res.status).toBe(200);
    expect(res.body.daily_send_limit).toBe(15);
    res = await api.patch('/api/settings').send({ daily_send_limit: 0 });
    expect(res.status).toBe(400);
    res = await api.patch('/api/settings').send({ unknown_key: 1 });
    expect(res.status).toBe(400);
  });

  it('dashboard summary returns zero counts on empty DB', async () => {
    const res = await api.get('/api/dashboard/summary');
    expect(res.status).toBe(200);
    expect(res.body.stats.jobs).toBe(0);
    expect(res.body.stats.followupsDue).toBe(0);
    expect(res.body.pipeline).toHaveLength(7);
  });

  it('integration status never leaks secrets', async () => {
    const res = await api.get('/api/integrations/status');
    expect(JSON.stringify(res.body)).not.toMatch(/0000000000/);
    expect(res.body.encryption.configured).toBe(true);
  });
});

describe('schema constraints', () => {
  it('enforces unique application per job and contact dedupe', async () => {
    const db = getDb();
    const [companyId] = await db('companies').insert({ name: 'Acme', normalized_name: 'acme' });
    const [jobId] = await db('jobs').insert({ company_id: companyId, title: 'SWE' });
    await db('applications').insert({ job_id: jobId });
    await expect(db('applications').insert({ job_id: jobId })).rejects.toThrow(/UNIQUE/);
    await db('contacts').insert({ company_id: companyId, full_name: 'A', normalized_name: 'a', linkedin_url_normalized: 'linkedin.com/in/a' });
    await expect(
      db('contacts').insert({ company_id: companyId, full_name: 'B', normalized_name: 'b', linkedin_url_normalized: 'linkedin.com/in/a' })
    ).rejects.toThrow(/UNIQUE/);
  });

  it('enforces enum CHECK constraints and foreign keys', async () => {
    const db = getDb();
    const [companyId] = await db('companies').insert({ name: 'Acme', normalized_name: 'acme' });
    await expect(db('contacts').insert({ company_id: companyId, full_name: 'A', normalized_name: 'a', verification_status: 'bogus' })).rejects.toThrow(/CHECK/);
    await expect(db('jobs').insert({ company_id: 999, title: 'x' })).rejects.toThrow(/FOREIGN KEY/);
  });
});

describe('utils', () => {
  it('encrypts and decrypts round-trip; tampering fails', () => {
    const c = encrypt('secret-refresh-token');
    expect(c).not.toContain('secret');
    expect(decrypt(c)).toBe('secret-refresh-token');
    const parts = c.split('.');
    parts[2] = Buffer.from('tampered').toString('base64');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });

  it('normalizes names and URLs', () => {
    expect(normalizeCompanyName('Acme Technologies Pvt. Ltd.')).toBe('acme');
    expect(normalizeLinkedInProfile('https://www.linkedin.com/in/Jane-Doe/?utm=x')).toBe('linkedin.com/in/jane-doe');
    expect(normalizeLinkedInProfile('https://linkedin.com/company/acme')).toBeNull();
    expect(normalizeUrl('https://WWW.Example.com/jobs/1/?a=b#x')).toBe('example.com/jobs/1');
  });
});
