/**
 * Deterministic section parser: splits a JD into headed sections and returns bullet lists
 * for responsibilities / requirements / preferred / benefits / education. Verbatim text only.
 */
const HEADINGS = [
  ['preferred', /\b(nice[- ]to[- ]have|preferred|bonus( points)?|good[- ]to[- ]have|desired|pluses|extra credit|it'?s a plus)\b/i],
  ['benefits', /\b(benefits?|perks|what we offer|we offer|why join|why you'?ll love|compensation (and|&) benefits|what'?s in it for you)\b/i],
  ['education', /\beducation(al)?\b/i],
  ['responsibilities', /\b(responsibilit(y|ies)|what you('|’)?ll (do|be doing)|what you will (do|be doing)|duties|day[- ]to[- ]day|in this role|your role|the role|you will|key accountabilities|your impact|what you'?ll work on)\b/i],
  ['qualifications', /\b(requirements?|qualifications?|what you('|’)?ll need|what you will need|what we('|’)?re looking for|must[- ]haves?|who you are|about you|you have|you bring|skills|experience required|what you bring)\b/i],
];
const BULLET = /^\s*(?:[-*•●▪◦·‣–]|\d{1,2}[.)])\s+/;

function headingKey(line) {
  // "Compensation: ₹35 LPA" / "Questions? Email …" — an inline label ends the current section.
  if (!BULLET.test(line) && /^[A-Z][\w &'/-]{1,30}[:?]\s+\S/.test(line.trim())) return 'other';
  const l = line.trim().replace(/[:：]$/, '').replace(/^#+\s*/, '');
  if (!l || l.length > 70 || BULLET.test(line) || /[.!?]$/.test(l)) return null;
  if (l.split(/\s+/).length > 9) return null;
  for (const [key, re] of HEADINGS) if (re.test(l)) return key;
  return line.trim().endsWith(':') || /^[A-Z][A-Za-z '&/-]+$/.test(l) ? 'other' : null;
}

export function parseSections(text) {
  const out = { responsibilities: [], qualifications: [], preferred: [], benefits: [], education: [] };
  let current = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const key = headingKey(raw);
    if (key) {
      current = key === 'other' ? null : key;
      continue;
    }
    if (!current) continue;
    const item = line.replace(BULLET, '').trim();
    if (item.length < 3 || item.length > 400) continue;
    if (!out[current].includes(item)) out[current].push(item);
  }
  for (const k of Object.keys(out)) out[k] = out[k].slice(0, 25);
  return out;
}
