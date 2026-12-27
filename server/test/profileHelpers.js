/** Synthetic profile texts in the two layouts Tavily returns. All people and companies here are made up. */
export const bulletProfile = (name, jobs, { headline = null, seniority = null, location = null } = {}) =>
  [`# ${name}`, '', headline && `**Headline:** ${headline}`, seniority && `**Seniority:** ${seniority}`, location && `**Location:** ${location}`, '', '## Experience', ...jobs.map(([title, company, dates]) => `- **${title}** at ${company}${dates ? ` (${dates})` : ''}`), '', '## Education', '- Test University'].filter((l) => l !== null && l !== false).join('\n');

export const headingProfile = (name, jobs, { headline = null, location = 'Bengaluru, Karnataka, India, IN' } = {}) =>
  [`# ${name}`, headline && `**${headline}**`, `${location}  `, '329 connections, 344 followers', '', '## Experience', ...jobs.flatMap(([title, company, dates, slug]) => [`### ${title}  `, `[${company}](https://in.linkedin.com/company/${slug || company.toLowerCase()})  `, `${dates}   `, 'Bengaluru, Karnataka, India  ', '']), '## Education', 'N/A'].filter((l) => l !== null).join('\n');

/** Work history for a current job, for search results that must be accepted. */
export const nowAt = (name, title, company = 'Acme', opts = {}) => bulletProfile(name, [[title, company, 'Jan 2024 to present']], opts);

/** Adds the matching work history to a search result titled "Name - Role - Company | LinkedIn" (its snippet or content). */
export function withHistory(result) {
  const [name, role, company] = result.title.replace(/ \| LinkedIn$/, '').split(' - ');
  if (!company) return result;
  const field = 'content' in result ? 'content' : 'snippet';
  return { ...result, [field]: `${result[field] || ''}\n${nowAt(name, role, company)}` };
}
