import { getDb } from '../../db/connection.js';
import { contactRepository } from '../../repositories/contactRepository.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { AppError, badRequest, notFound, conflict } from '../../utils/errors.js';
import { normalizePersonName } from '../../utils/normalize.js';
import { logger } from '../../config/logger.js';
import { EMAIL_PROVIDER_ADAPTERS } from '../../integrations/emailProviders/index.js';
import { PROVIDERS } from '../providers/catalog.js';
import { providerUsage as defaultUsage } from '../providers/providerUsage.js';
import { createProviderService } from '../providers/providerService.js';
import { contactService } from './contactService.js';
import { suppressions } from './evidence.js';

/**
 * Per-contact email actions (M7.3, D5/D7). Each runs only when you click it and confirm, for the provider you pick:
 *  - find_email: sends the person's first and last name and the company's domain; nothing else.
 *  - verify_email (deliverability): sends the email address only.
 *
 * Gates, checked on every call (403 → nothing is sent): the provider's key, its own consent in Settings, then the
 * monthly budget (409). Never called from discovery or any background task (import-graph test).
 *
 * Results:
 *  - a found email is stored as data_provider evidence, at most Public (Inferred for a pattern guess); it never becomes
 *    Verified or User-confirmed and never replaces an email you confirmed or a stronger one;
 *  - the check a provider includes with a found email is kept as that address's deliverability (no second charge), only
 *    when that address is the one shown and has no result yet;
 *  - deliverability is written only to email_deliverability*; it never changes email_status, sendability, identity,
 *    employment or relevance.
 *
 * The audit log records the action, provider, outcome and credits, never the name, domain or email address. Errors
 * returned to you or logged never contain keys (they are sent in headers) or the person's details.
 */
const ACTIONS = { find_email: 'find', verify_email: 'verify' };

function splitName(fullName) {
  const parts = normalizePersonName(fullName || '')
    ? String(fullName).trim().replace(/\s*\(.*?\)\s*/g, ' ').split(/\s+/).filter((p) => /\p{L}/u.test(p))
    : [];
  if (parts.length < 2) return null;
  return { firstName: parts[0], lastName: parts[parts.length - 1] };
}

export function createContactEmailService({ usage = defaultUsage, adapters = EMAIL_PROVIDER_ADAPTERS, now = () => new Date() } = {}) {
  const providers = createProviderService({ usage });

  async function load(contactId) {
    const contact = await contactRepository.findById(contactId);
    if (!contact) throw notFound('Contact');
    const company = await companyRepository.findById(contact.company_id);
    return { contact, company };
  }

  /** What exactly would be sent, plus whether the provider is available for this action. No network, no charge. */
  async function preview(contactId, provider, action) {
    const p = PROVIDERS[provider];
    if (!p || p.kind !== 'email') throw badRequest('Unknown email provider', { code: 'PROVIDER_UNKNOWN' });
    const { contact, company } = await load(contactId);
    const status = await providers.status(provider);
    const gate = status.actions[action];
    const problems = [];
    let sends;
    if (action === 'find_email') {
      const name = splitName(contact.full_name);
      if (!name) problems.push('A first and last name are needed.');
      if (!company?.domain) problems.push('The company’s website (domain) is needed — add it on the company page.');
      sends = { first_name: name?.firstName ?? null, last_name: name?.lastName ?? null, domain: company?.domain ?? null };
    } else {
      if (!contact.email) problems.push('This contact has no email address to check.');
      sends = { email: contact.email ?? null };
    }
    const checked = action === 'verify_email' && contact.email && contact.email_deliverability_checked_at && contact.email_deliverability !== 'unknown'
      ? `Already checked on ${new Date(contact.email_deliverability_checked_at).toISOString().slice(0, 10)} by ${PROVIDERS[contact.email_deliverability_provider]?.label || 'a provider'}: ${contact.email_deliverability}. Checking again may cost credits. `
      : '';
    const current = contact.email ? { email: contact.email, email_status: contact.email_status } : null;
    return {
      provider,
      label: p.label,
      action,
      sends,
      sends_description: action === 'find_email' ? `${p.label} receives only the first name, last name and company domain shown here.` : `${p.label} receives only this email address.`,
      cost: gate.cost,
      unit: p.unit,
      usage: status.usage,
      available: gate.available && !problems.length,
      blocked_reason: gate.blocked_reason ?? (problems.length ? 'missing_details' : null),
      message: gate.message ?? (problems.length ? problems.join(' ') : null),
      current,
      result_note:
        action === 'find_email'
          ? `A found email is stored as Public (or Inferred if ${p.label} only guessed it from a pattern) with ${p.label} as its source. It can’t be used for sending until you confirm it${current ? ', and it won’t replace the email already shown' : ''}.`
          : `${checked}The result is shown next to the email only. It never makes an email sendable or changes its status; only your confirmation does.`,
    };
  }

  /** Refuse (403/409/422) before anything is sent. */
  async function gate(contactId, provider, action, { confirm }) {
    if (confirm !== true) throw badRequest('Confirm the request first', { code: 'CONFIRMATION_REQUIRED' });
    const pv = await preview(contactId, provider, action);
    if (pv.blocked_reason === 'no_key') throw new AppError(403, pv.message, { code: 'PROVIDER_NOT_CONFIGURED' });
    if (pv.blocked_reason === 'no_consent') throw new AppError(403, pv.message, { code: 'PROVIDER_CONSENT_REQUIRED' });
    if (pv.blocked_reason === 'budget_exhausted') throw new AppError(409, pv.message, { code: 'PROVIDER_BUDGET_EXHAUSTED' });
    if (pv.blocked_reason === 'not_in_plan') throw new AppError(403, pv.message, { code: 'PROVIDER_ACTION_UNAVAILABLE' });
    if (pv.blocked_reason === 'missing_details') throw new AppError(422, pv.message, { code: 'CONTACT_DETAILS_MISSING' });
    return pv;
  }

  const audit = (contactId, action, changes) => getDb()('audit_log').insert({ entity_type: 'contact', entity_id: contactId, action, changes: JSON.stringify(changes) });

  async function run(provider, action, pv, call, costOf) {
    try {
      // The reservation re-checks the budget atomically (another click or run may have used it meanwhile).
      return await usage.metered(provider, { max: pv.cost, purpose: action }, call, { costOf });
    } catch (err) {
      logger.warn({ provider, action, code: err.code, status: err.details?.status }, 'Email provider call failed');
      throw err;
    }
  }

  return {
    preview,

    async findEmail(contactId, { provider, confirm }) {
      const pv = await gate(contactId, provider, 'find_email', { confirm });
      const adapter = adapters[provider];
      const { contact, company } = await load(contactId);
      const args = { domain: pv.sends.domain, firstName: pv.sends.first_name, lastName: pv.sends.last_name };
      let result;
      try {
        result = await run(provider, 'find_email', pv, () => adapter.findEmail(args), adapter.findCost);
      } catch (err) {
        await audit(contactId, 'provider_find_email', { provider, outcome: err.code === 'PROVIDER_BUDGET_EXHAUSTED' ? 'budget_exhausted' : 'failed', error_code: err.code ?? null });
        if (err.code === 'PROVIDER_BUDGET_EXHAUSTED') throw err;
        throw new AppError(502, `${pv.label} could not be reached or returned an error. No credit was counted unless the request may have reached it.`, { code: 'PROVIDER_FAILED' });
      }
      const label = pv.label;
      if (!result?.email) {
        await contactRepository.update(contactId, { email_search_note: [contact.email_search_note, `${label} found no email.`].filter(Boolean).join(' ').slice(0, 1000), email_searched_at: getDb().fn.now() });
        await audit(contactId, 'provider_find_email', { provider, outcome: 'not_found', credits: adapter.findCost(result) });
        return { outcome: 'not_found', provider, label, contact: await contactService.get(contactId) };
      }
      // An address of someone you deleted with "Delete and forget" is not stored.
      if (await suppressions.isSuppressed(company.id, { email: result.email })) {
        await audit(contactId, 'provider_find_email', { provider, outcome: 'suppressed', credits: adapter.findCost(result) });
        return { outcome: 'suppressed', provider, label, contact: await contactService.get(contactId) };
      }
      const evidenceText = `${label} email finder${result.score != null ? ` (score ${result.score})` : ''}; ${label}'s status: ${result.email_status === 'inferred' ? 'pattern guess, no public source' : result.email_status === 'verified_public' ? 'found on public pages and verified by them' : 'found on public pages'}`;
      const { changed, observation } = await getDb().transaction((trx) =>
        contactService.addProviderEmail(contactId, { provider, label, email: result.email, email_status: result.email_status, source_url: result.source_url, evidence: evidenceText }, trx)
      );
      await contactRepository.update(contactId, { email_searched_at: getDb().fn.now() });
      const shown = 'email' in changed ? 'shown' : 'alternative';
      // The provider already verified this address as part of the search: keep that result instead of paying for it again.
      let deliverability = null;
      if (result.verification) {
        const n = await getDb()('contacts')
          .where({ id: contactId, email: result.email, email_deliverability: 'unknown' })
          .update({ email_deliverability: result.verification.result, email_deliverability_checked_at: now().toISOString(), email_deliverability_provider: provider });
        if (n === 1) deliverability = result.verification.result;
      }
      await audit(contactId, 'provider_find_email', { provider, outcome: 'found', stored_as: observation.email_status, shown, ...(deliverability ? { deliverability } : {}), credits: adapter.findCost(result) });
      return { outcome: 'found', provider, label, stored_as: observation.email_status, shown, deliverability, contact: await contactService.get(contactId) };
    },

    async checkDeliverability(contactId, { provider, confirm }) {
      const pv = await gate(contactId, provider, 'verify_email', { confirm });
      const adapter = adapters[provider];
      let result;
      try {
        result = await run(provider, 'verify_email', pv, () => adapter.verifyEmail(pv.sends.email), adapter.verifyCost);
      } catch (err) {
        await audit(contactId, 'provider_check_deliverability', { provider, outcome: err.code === 'PROVIDER_BUDGET_EXHAUSTED' ? 'budget_exhausted' : 'failed', error_code: err.code ?? null });
        if (err.code === 'PROVIDER_BUDGET_EXHAUSTED') throw err;
        throw new AppError(502, `${pv.label} could not be reached or returned an error. No credit was counted unless the request may have reached it.`, { code: 'PROVIDER_FAILED' });
      }
      // Only the deliverability columns, and only if the email is still the one that was checked.
      const n = await getDb()('contacts')
        .where({ id: contactId, email: pv.sends.email })
        .update({ email_deliverability: result.result, email_deliverability_checked_at: now().toISOString(), email_deliverability_provider: provider });
      if (n !== 1) throw conflict('The email changed while it was being checked; check it again.', { code: 'EMAIL_CHANGED' });
      await audit(contactId, 'provider_check_deliverability', { provider, outcome: result.result, credits: adapter.verifyCost(result) });
      return { outcome: result.result, provider, label: pv.label, contact: await contactService.get(contactId) };
    },
  };
}

export const contactEmailService = createContactEmailService();
