import { github } from '../../../integrations/github.js';
import { domainFromUrl, normalizeLinkedInProfile } from '../../../utils/normalize.js';
import { companyRepository } from '../../../repositories/companyRepository.js';
import { classifyRole } from '../../contacts/roles.js';

const MAX_MEMBERS = 15;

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
    const members = await github.publicMembers(org, MAX_MEMBERS);
    if (!members.length) return { candidates: [], notes: [...notes, `GitHub org "${org}" has no public members`] };

    const candidates = [];
    let unnamed = 0;
    for (const m of members) {
      const u = await github.getUser(m.login);
      if (!u?.name || u.name.trim().split(/\s+/).length < 2) {
        unnamed++;
        continue; // never use a username as a person's name
      }
      const bioRole = classifyRole(u.bio);
      const linkedin = [u.blog, ...(u.bio?.match(/https?:\/\/\S*linkedin\.com\/in\/\S+/g) || [])].find((x) => x && normalizeLinkedInProfile(x.startsWith('http') ? x : `https://${x}`));
      candidates.push({
        full_name: u.name.trim(),
        designation: bioRole !== 'other' ? u.bio.trim().slice(0, 200) : null,
        github_username: u.login,
        email: u.email || null, // only the email the user chose to make public on their profile
        linkedin_url: linkedin ? (linkedin.startsWith('http') ? linkedin : `https://${linkedin}`) : null,
        verification_status: 'verified_public',
        notes: [`Public member of the ${org} GitHub org.`, u.bio && `Bio: ${u.bio}`, u.location && `Location: ${u.location}`].filter(Boolean).join(' '),
        source: { type: 'github', url: u.html_url, evidence: `Public member of github.com/${org}${u.company ? `; profile company: ${u.company}` : ''}`, fields: ['full_name', u.email && 'email', linkedin && 'linkedin_url'].filter(Boolean) },
      });
    }
    notes.push(`Checked ${members.length} public members of "${org}"${unnamed ? `; ${unnamed} skipped (no full name on profile)` : ''}`);
    return { candidates, notes };
  },
};
