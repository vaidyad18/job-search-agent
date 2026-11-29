import { z } from 'zod';

/** Optional nullable trimmed string; empty string becomes null. */
export const optStr = (max = 500) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const optUrl = () =>
  z
    .string()
    .trim()
    .max(2000)
    .nullish()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^https?:\/\/[^\s]+$/i.test(v), 'Must be an http(s) URL');

export const strList = (maxItems = 50, maxLen = 500) => z.array(z.string().trim().min(1).max(maxLen)).max(maxItems).default([]);

export const idParam = z.object({ id: z.coerce.number().int().positive() });

/** YYYY or YYYY-MM or "Present"-like free text kept short. */
export const partialDate = () => optStr(20);

/**
 * PATCH helper. Zod 4 applies .default() values even inside .partial(), which would silently
 * reset omitted fields. This parses with the partial schema, then keeps only keys the client sent.
 * Returns an object with .parse() so it works with the validate() middleware.
 */
export function patchOf(objectSchema) {
  const partial = objectSchema.partial();
  return {
    parse(input) {
      const data = partial.parse(input ?? {});
      const sent = new Set(Object.keys(input ?? {}));
      return Object.fromEntries(Object.entries(data).filter(([k]) => sent.has(k)));
    },
  };
}
