import { z } from 'zod';

/**
 * M8.1 timeline query parameters. The cursor is opaque to clients: base64url JSON of the last item's sort key
 * { t: occurred_at as stored, r: logical rank, s: source code, i: source row id }. Anything else is a 400.
 */
// Exactly the stored form (SQLite CURRENT_TIMESTAMP, UTC): it is compared as text, so no other form is accepted.
const DB_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const cursorKey = z.object({ t: z.string().regex(DB_TIME), r: z.number().int().min(0).max(1000), s: z.number().int().min(1).max(4), i: z.number().int().positive() }).strict();

export const encodeCursor = (key) => Buffer.from(JSON.stringify(key)).toString('base64url');

export const cursorSchema = z
  .string()
  .max(300)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid cursor')
  .transform((value, ctx) => {
    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    } catch {
      parsed = null;
    }
    const r = cursorKey.safeParse(parsed);
    if (!r.success) {
      ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
      return z.NEVER;
    }
    return r.data;
  });

const page = { cursor: cursorSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(25) };
const id = z.coerce.number().int().positive();

export const contactTimelineQuery = z.object({ ...page, job_id: id.optional() });
export const jobTimelineQuery = z.object({ ...page, contact_id: id.optional() });
export const campaignTimelineQuery = z.object(page);
