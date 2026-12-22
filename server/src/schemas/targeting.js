import { z } from 'zod';
import { LOCATION_MODES } from '../services/discovery/targeting/extract.js';

/**
 * PUT /api/jobs/:id/people/targeting (M7.4). Every field is optional: only the fields you send change. null returns a
 * field to its suggestion (or default). Values go into search queries, so they are plain text: letters, numbers,
 * spaces and a few punctuation marks; no quotes, operators or line breaks.
 */
const TERM_RE = /^[\p{L}\p{N}][\p{L}\p{N} .,&/+#'()-]*$/u;
const term = z
  .string()
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'Line breaks and control characters are not allowed')
  .transform((s) => s.trim())
  .pipe(z.string().min(1).max(80))
  .transform((s) => s.replace(/\s+/g, ' '))
  .refine((s) => TERM_RE.test(s), "Use letters, numbers, spaces and . , & / + # ' ( ) - only");
const list = (max) =>
  z
    .array(term)
    .max(max, `At most ${max} values`)
    .transform((items) => items.filter((v, i) => items.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i))
    .nullable();

export const targetingUpdateSchema = z
  .object({
    teams: list(10),
    departments: list(5),
    roles: list(10),
    locations: list(10),
    location_mode: z.enum(LOCATION_MODES).nullable(),
    include: z.object({ recruiters: z.boolean().nullable(), hr_generalists: z.boolean().nullable(), executives: z.boolean().nullable() }).partial().strict(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Send at least one field to change');
