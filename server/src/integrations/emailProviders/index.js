import { hunter } from './hunter.js';
import { tomba } from './tomba.js';

/**
 * Optional email providers (Hunter, Tomba). M7.3: each is used only for the provider you pick in a per-contact action
 * you confirm, with that provider's key and consent (services/contacts/contactEmailService.js). There is no automatic
 * chain from one provider to another and no lookup during discovery.
 *
 * Adapter: { name, label, findEmail({ domain, firstName, lastName }) → { email, email_status, source_url, score, verification } | null,
 *            findCost(result), verifyEmail(email) → { result, provider_status }, verifyCost(result) }.
 * email_status is the provider's own claim; it can only lower the stored status (a data provider's result is stored as
 * at most public_unverified, services/contacts/trust.js), so it never becomes sendable without your confirmation.
 */
export const EMAIL_PROVIDER_ADAPTERS = Object.freeze({ hunter, tomba });
