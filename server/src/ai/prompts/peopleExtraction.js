import { aiInputLimit } from '../index.js';
import { z } from 'zod';

export const peopleOutput = z.object({
  people: z
    .array(z.object({ full_name: z.string(), designation: z.string().nullish(), department: z.string().nullish() }))
    .nullish()
    .transform((v) => v || []),
});

export const PEOPLE_SYSTEM = `You list people who are explicitly named on a company web page or job posting.
- Only include real individual people whose full name appears verbatim in the text. Copy names and titles exactly.
- Never invent, complete or guess names, titles, emails or profiles. If unsure, leave the person out.
- designation: the person's job title exactly as written, or null. department: only if stated, else null.
- Return {"people": []} if nobody is named.`;

export function buildPeoplePrompt({ text, company }) {
  return `Company: ${company}\nReturn JSON {"people":[{"full_name","designation","department"}]}.\n\nTEXT:\n"""\n${text.slice(0, aiInputLimit(20000))}\n"""`;
}
