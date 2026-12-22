import { generateStructured, getAiProvider } from '../../ai/index.js';
import { peopleOutput, PEOPLE_SYSTEM, buildPeoplePrompt } from '../../ai/prompts/peopleExtraction.js';
import { logger } from '../../config/logger.js';
import { settingsRepository } from '../../repositories/settingsRepository.js';

/**
 * D6 (M7.1): page text containing people's names, and contact details for ranking, go to an AI provider only after you
 * turn on "AI processing of contact data" in Settings. This is separate from ai_data_consent (your own profile data
 * sent to a cloud provider) and applies to every provider, local or cloud. Off by default.
 */
export const aiContactConsent = async () => (await settingsRepository.get('ai_contact_consent')) === true;
export { AI_CONTACT_CONSENT_MESSAGE } from './people.js';

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * AI-assisted people extraction, then grounded: a person is kept only if the name appears verbatim
 * in the text; a designation is kept only if it also appears verbatim.
 */
export async function aiPeople(text, company) {
  if (!getAiProvider().configured || text.length < 40) return { people: [], aiUsed: false };
  if (!(await aiContactConsent())) return { people: [], aiUsed: false, consentMissing: true };
  try {
    const { people } = await generateStructured({ purpose: 'people_extraction', system: PEOPLE_SYSTEM, prompt: buildPeoplePrompt({ text, company }), schema: peopleOutput });
    const hay = norm(text);
    const grounded = people
      .filter((p) => p.full_name.trim().split(/\s+/).length >= 2 && hay.includes(norm(p.full_name)))
      .map((p) => ({ full_name: p.full_name.trim(), designation: p.designation && hay.includes(norm(p.designation)) ? p.designation.trim() : null, department: p.department && hay.includes(norm(p.department)) ? p.department.trim() : null }));
    return { people: grounded, aiUsed: true, dropped: people.length - grounded.length };
  } catch (err) {
    logger.warn({ code: err.code }, 'AI people extraction failed');
    return { people: [], aiUsed: false, error: err.message };
  }
}
/** Whether aiPeople can do anything now: 'ok', 'not_configured' or 'no_consent' (no AI call is made). */
aiPeople.status = async () => (!getAiProvider().configured ? 'not_configured' : (await aiContactConsent()) ? 'ok' : 'no_consent');

