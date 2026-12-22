import { z } from 'zod';
import { PLATFORMS } from '../services/jobDiscovery/boards.js';

export { preferencesSchema as discoveryPreferencesSchema } from '../services/jobDiscovery/preferences.js';

const companyName = z.string().trim().min(1, 'Company name is required').max(200);
// The board identifier or public board URL is checked against the platform's own hosts by parseBoard (400 INVALID_BOARD).
const board = z.string().trim().min(1, 'Board identifier or URL is required').max(500);

export const sourceCreateSchema = z.object({ platform: z.enum(PLATFORMS), board, company_name: companyName, enabled: z.boolean().optional() }).strict();

export const sourceUpdateSchema = z
  .object({ platform: z.enum(PLATFORMS), board, company_name: companyName, enabled: z.boolean() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const runsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
