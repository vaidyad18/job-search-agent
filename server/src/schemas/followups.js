import { z } from 'zod';
import { isTimeZone } from '../services/followups/schedule.js';

/** M8.2: your time zone, from the browser (an IANA name such as "Europe/London"). */
export const timeZone = z.string().max(64).refine(isTimeZone, 'Unknown time zone');

/** A follow-up time from the browser: ISO 8601 with a zone ("2027-01-05T09:30:00.000Z" or "+05:30"). */
export const dueAt = z
  .string()
  .max(40)
  .refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)) && realDay(v), 'Use an ISO date and time with a time zone');

/** Refuse days that don't exist (e.g. 30 February), which Date.parse would quietly roll over. */
function realDay(v) {
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
