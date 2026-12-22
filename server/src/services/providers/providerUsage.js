import { getDb } from '../../db/connection.js';
import { settingsRepository } from '../../repositories/settingsRepository.js';
import { AppError } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { PROVIDERS, DEFAULT_BUDGETS } from './catalog.js';

/**
 * Monthly usage and budgets of paid providers (M7.3).
 *
 * Every metered call goes through `metered()`:
 *   1. reserve the call's maximum cost — one atomic UPDATE that succeeds only while used + reserved + cost ≤ budget, so
 *      concurrent calls (several discovery runs, a click while a run is going) can never exceed the budget together;
 *   2. make the call (no automatic retries: one reservation = one request);
 *   3. settle with the provider's actual charge (e.g. Hunter charges nothing when no email is found), or refund the
 *      whole reservation when the provider certainly did not charge (it answered with an HTTP error, or the request
 *      never left). A timeout or an unreadable answer counts as charged: the request may have reached the provider.
 *
 * Months are calendar months in UTC ("YYYY-MM"), whatever the computer's time zone; a reservation is settled in the
 * month it was made. Providers bill on their own cycle, which is why the default budgets stay below their free tiers.
 * A reservation left open by a crash is settled at its full amount after RESERVATION_TTL_MS (never under-counted).
 *
 * Nothing personal is stored: provider, month, amounts and a short purpose label only.
 */
export const RESERVATION_TTL_MS = 15 * 60_000;
const EPSILON = 1e-9;

export const monthKey = (d) => new Date(d).toISOString().slice(0, 7);
export const monthResetsAt = (d) => {
  const x = new Date(d);
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 1)).toISOString();
};

export class BudgetExhaustedError extends AppError {
  constructor(provider, { budget, used, reserved }) {
    const label = PROVIDERS[provider]?.label || provider;
    super(409, `The monthly ${label} budget is used up (${fmt(used + reserved)} of ${fmt(budget)} ${PROVIDERS[provider]?.unit || 'credits'}). It resets on the 1st (UTC); you can change the budget in Settings.`, {
      code: 'PROVIDER_BUDGET_EXHAUSTED',
      details: { provider, budget, used, reserved },
    });
  }
}
const fmt = (n) => (Math.round(n * 10) / 10).toString();

/** Did the provider certainly not charge for this failed call? */
export function certainlyNotCharged(err) {
  if (err instanceof BudgetExhaustedError) return true;
  if (err?.code === 'INVALID_URL') return true; // refused before sending
  if (err?.code === 'UPSTREAM_RATE_LIMITED') return true; // HTTP 429
  if (err?.code === 'UPSTREAM_ERROR' && err?.details?.status) return true; // the provider answered with an HTTP error
  if (err?.code === 'UPSTREAM_UNAVAILABLE' && err?.details?.timeout === false) return true; // connection failed, nothing sent
  return false;
}

export function createProviderUsage({ now = () => new Date(), db: dbOverride } = {}) {
  const db = () => dbOverride || getDb();
  const ts = () => now().toISOString();

  const usage = {
    async budgets() {
      const stored = (await settingsRepository.get('provider_budgets', db())) || {};
      return { ...DEFAULT_BUDGETS, ...stored };
    },
    async budgetFor(provider) {
      return (await usage.budgets())[provider] ?? null;
    },

    async ensureRow(provider, month, trx) {
      await trx('provider_usage').insert({ provider, month, updated_at: ts() }).onConflict(['provider', 'month']).ignore();
    },

    /** Settle reservations left open too long (crash, killed process) at their full amount. */
    async expireStale() {
      const cutoff = new Date(now().getTime() - RESERVATION_TTL_MS).toISOString();
      const stale = await db()('provider_reservations').where({ status: 'open' }).where('created_at', '<', cutoff);
      for (const r of stale) await usage.close(r.id, { status: 'expired', charged: r.amount });
      if (stale.length) logger.warn({ count: stale.length }, 'Settled stale provider reservations at their full amount');
      return stale.length;
    },

    /** Reserve `amount` for one call. Throws BudgetExhaustedError (409) without calling anyone when it doesn't fit. */
    async reserve(provider, amount, { purpose = null } = {}) {
      if (!PROVIDERS[provider]) throw new Error(`Unknown provider ${provider}`);
      await usage.expireStale();
      const budget = await usage.budgetFor(provider);
      const month = monthKey(now());
      const reserved = await db().transaction(async (trx) => {
        await usage.ensureRow(provider, month, trx);
        const q = trx('provider_usage').where({ provider, month });
        if (budget != null) q.whereRaw('used + reserved + ? <= ?', [amount, budget + EPSILON]);
        const n = await q.update({ reserved: trx.raw('reserved + ?', [amount]), updated_at: ts() });
        if (n !== 1) return null;
        const [id] = await trx('provider_reservations').insert({ provider, month, amount, purpose, created_at: ts() });
        return { id, provider, month, amount };
      });
      if (reserved) return reserved;
      // Refused: counted outside the (empty) transaction so the count is kept.
      await db()('provider_usage').where({ provider, month }).increment('blocked_calls', 1);
      const row = await db()('provider_usage').where({ provider, month }).first();
      throw new BudgetExhaustedError(provider, { budget, used: row.used, reserved: row.reserved });
    },

    /** Close an open reservation: settled/expired (charged) or refunded (charged 0). Idempotent. */
    async close(id, { status, charged }) {
      return db().transaction(async (trx) => {
        const r = await trx('provider_reservations').where({ id, status: 'open' }).first();
        if (!r) return false;
        const amount = Math.max(0, Number(charged) || 0);
        const n = await trx('provider_reservations').where({ id, status: 'open' }).update({ status, charged: amount, settled_at: ts() });
        if (n !== 1) return false;
        const patch = { reserved: trx.raw('MAX(0, reserved - ?)', [r.amount]), used: trx.raw('used + ?', [amount]), updated_at: ts() };
        if (status === 'refunded') patch.refunded_calls = trx.raw('refunded_calls + 1');
        else patch.calls = trx.raw('calls + 1');
        await trx('provider_usage').where({ provider: r.provider, month: r.month }).update(patch);
        return true;
      });
    },
    settle: (id, charged) => usage.close(id, { status: 'settled', charged }),
    refund: (id) => usage.close(id, { status: 'refunded', charged: 0 }),

    /**
     * Run `call` under a reservation of `max`. `costOf(result)` gives the provider's actual charge (default: max).
     * Errors are re-thrown after settling or refunding.
     */
    async metered(provider, { max, purpose }, call, { costOf = () => max } = {}) {
      const r = await usage.reserve(provider, max, { purpose });
      let result;
      try {
        result = await call();
      } catch (err) {
        if (certainlyNotCharged(err)) await usage.refund(r.id);
        else await usage.settle(r.id, max);
        throw err;
      }
      let charged = max;
      try {
        const c = costOf(result);
        if (Number.isFinite(c) && c >= 0) charged = c;
      } catch {
        // keep max
      }
      await usage.settle(r.id, charged);
      return result;
    },

    /** This month's figures for one provider (no network). */
    async status(provider) {
      await usage.expireStale();
      const month = monthKey(now());
      const row = (await db()('provider_usage').where({ provider, month }).first()) || { used: 0, reserved: 0, calls: 0, refunded_calls: 0, blocked_calls: 0 };
      const budget = await usage.budgetFor(provider);
      const spent = row.used + row.reserved;
      return {
        month,
        resets_at: monthResetsAt(now()),
        budget,
        used: row.used,
        reserved: row.reserved,
        remaining: budget == null ? null : Math.max(0, budget - spent),
        exhausted: budget != null && spent + EPSILON >= budget,
        calls: row.calls,
        refunded_calls: row.refunded_calls,
        blocked_calls: row.blocked_calls,
      };
    },
  };
  return usage;
}

export const providerUsage = createProviderUsage();
