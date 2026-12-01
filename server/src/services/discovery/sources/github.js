import { github } from '../../../integrations/github.js';
import { domainFromUrl, normalizeLinkedInProfile } from '../../../utils/normalize.js';
import { companyRepository } from '../../../repositories/companyRepository.js';
import { classifyLevel } from '../../contacts/roles.js';
import { publicEmailStatus } from '../email.js';

const MAX_USERS = 15;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Find the company's GitHub org: use the saved one, or search and accept only an org whose website matches the company domain. */
async function resolveOrg(company, notes) {
  if (company.github_org) return company.github_org;
  if (!company.domain) {
    notes.push('No company domain/website and no GitHub org set — add one on the company page');
    return null;
  }
  for (const item of await github.searchOrgs(company.name)) {
    const org = await github.getOrg(item.login);
    const d = domainFromUrl(org?.blog?.startsWith('http') ? org.blog : org?.blog ? `https://${org.blog}` : '');
    if (d && (d === company.domain || d.endsWith(`.${company.domain}`))) {
      await companyRepository.update(company.id, { github_org: org.login });
      notes.push(`Matched GitHub org "${org.login}" (its website matches ${company.domain}) and saved it to the company`);
      return org.login;
    }
  }
  notes.push(`No GitHub org with a website matching ${company.domain} — set the org manually on the company page if it has one`);
  return null;
}

export default {
  type: 'github',
  label: 'GitHub organization (public members)',
  async discover({ company }) {
    const notes = [];
    const org = await resolveOrg(company, notes);
    if (!org) return { candidates: [], notes };
    const members = await github.publicMembers(org, MAX_USERS);
    // Contributors to the org's recently active repos — kept only if their profile names the company (current association).
    const logins = new Map(members.map((m) => [m.login, 'member']));
    if (logins.size < MAX_USERS) {
      for (const repo of (await github.orgRepos(org, 3)).slice(0, 2)) {
        for (const c of await github.contributors(org, repo.name, 10)) if (!logins.has(c.login) && logins.size < MAX_USERS) logins.set(c.login, `contributor:${repo.name}`);
      }
    }
    if (!logins.size) return { candidates: [], notes: [...notes, `GitHub org "${org}" has no public members or contributors`] };

    const candidates = [];
    let unnamed = 0;
    let unaffiliated = 0;
    for (const [login, kind] of logins) {
      const u = await github.getUser(login);
      if (!u?.name || u.name.trim().split(/\s+/).length < 2) {
        unnamed++;
        continue; // never use a username as a person's name
      }
      if (kind !== 'member' && !(norm(u.company).includes(norm(org)) || norm(u.company).includes(norm(company.name)))) {
        unaffiliated++;
        continue;
      }
      const designation = classifyLevel(u.bio) !== 'other' ? u.bio.trim().slice(0, 200) : null;
      const linkedin = [u.blog, ...(u.bio?.match(/https?:\/\/\S*linkedin\.com\/in\/\S+/g) || [])].find((x) => x && normalizeLinkedInProfile(x.startsWith('http') ? x : `https://${x}`));
      candidates.push({
        full_name: u.name.trim(),
        designation,
        github_username: u.login,
        email: u.email || null, // only the email the user chose to make public on their profile
        email_status: publicEmailStatus(u.email, { companyDomain: company.domain, sourceUrl: u.html_url }),
        location: u.location || null,
        linkedin_url: linkedin ? (linkedin.startsWith('http') ? linkedin : `https://${linkedin}`) : null,
        verification_status: 'verified_public',
        confidence: kind === 'member' ? 0.6 : 0.5,
        notes: [kind === 'member' ? `Public member of the ${org} GitHub org.` : `Contributes to github.com/${org}/${kind.split(':')[1]}; profile company: ${u.company}.`, u.bio && `Bio: ${u.bio}`].filter(Boolean).join(' '),
        source: { type: 'github', url: u.html_url, evidence: kind === 'member' ? `Public member of github.com/${org}` : `Contributor to github.com/${org}/${kind.split(':')[1]}; profile company: ${u.company}`, fields: ['full_name', u.email && 'email', linkedin && 'linkedin_url'].filter(Boolean) },
      });
    }
    const members_ = logins.size;
    notes.push(`Checked ${members_} GitHub users for "${org}"${unnamed ? `; ${unnamed} skipped (no full name)` : ''}${unaffiliated ? `; ${unaffiliated} contributors skipped (profile doesn't name the company)` : ''}`);
    return { candidates, notes };
  },
};
