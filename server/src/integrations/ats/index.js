import * as greenhouse from './greenhouse.js';
import * as lever from './lever.js';
import * as ashby from './ashby.js';
import * as oracle from './oracle.js';

/** ATS adapters: { name, match(url) → params|null, fetchJob(params) → normalized job|null }. Add new ATSes here. */
export const ATS_ADAPTERS = [
  { name: 'greenhouse', ...greenhouse },
  { name: 'lever', ...lever },
  { name: 'ashby', ...ashby },
  { name: 'oracle_hcm', ...oracle },
];

export function detectAts(url) {
  for (const a of ATS_ADAPTERS) {
    try {
      const params = a.match(url);
      if (params) return { adapter: a, params };
    } catch {
      /* invalid URL */
    }
  }
  return null;
}
