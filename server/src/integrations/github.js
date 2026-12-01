import { env } from '../config/env.js';
import { fetchJson } from '../utils/http.js';
import { AppError } from '../utils/errors.js';

const API = 'https://api.github.com';
const headers = () => ({ Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) });

async function gh(path) {
  try {
    return await fetchJson(`${API}${path}`, { headers: headers() });
  } catch (err) {
    if (err.details?.status === 403 || err.details?.status === 429) {
      throw new AppError(429, `GitHub API rate limit reached${env.GITHUB_TOKEN ? '' : ' (add a free GITHUB_TOKEN to raise it from 60 to 5,000 requests/hour)'}`, { code: 'GITHUB_RATE_LIMITED' });
    }
    throw err;
  }
}

export const github = {
  getOrg: (org) => gh(`/orgs/${encodeURIComponent(org)}`),
  searchOrgs: async (q) => (await gh(`/search/users?q=${encodeURIComponent(`${q} type:org`)}&per_page=5`))?.items ?? [],
  publicMembers: async (org, limit) => ((await gh(`/orgs/${encodeURIComponent(org)}/public_members?per_page=${limit}`)) || []).slice(0, limit),
  getUser: (login) => gh(`/users/${encodeURIComponent(login)}`),
  orgRepos: async (org, n) => ((await gh(`/orgs/${encodeURIComponent(org)}/repos?sort=pushed&per_page=${n}&type=public`)) || []).filter((r) => !r.fork && !r.archived),
  contributors: async (org, repo, n) => ((await gh(`/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/contributors?per_page=${n}`)) || []).filter((u) => u.type === 'User'),
};
