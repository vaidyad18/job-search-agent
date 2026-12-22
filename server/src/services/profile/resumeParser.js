import { extractText, getDocumentProxy } from 'unpdf';
import mammoth from 'mammoth';
import { badRequest, unprocessable } from '../../utils/errors.js';

export const RESUME_TYPES = {
  pdf: { mime: 'application/pdf', ext: '.pdf' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: '.docx' },
  txt: { mime: 'text/plain', ext: '.txt' },
};

/** Identify file type from magic bytes (never trust the client-supplied mime type alone). */
export function detectResumeType(buffer, originalName = '') {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04 && /\.docx$/i.test(originalName)) return 'docx';
  if (/\.txt$/i.test(originalName) && !buffer.subarray(0, 4096).includes(0)) return 'txt';
  return null;
}

export async function extractResumeText(buffer, type) {
  let text;
  try {
    if (type === 'pdf') {
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      ({ text } = await extractText(pdf, { mergePages: true }));
    } else if (type === 'docx') {
      ({ value: text } = await mammoth.extractRawText({ buffer }));
    } else if (type === 'txt') {
      text = buffer.toString('utf8');
    } else {
      throw badRequest('Unsupported file type');
    }
  } catch (err) {
    if (err.status) throw err;
    throw unprocessable(`Could not read the file: ${err.message}`, { code: 'RESUME_PARSE_FAILED' });
  }
  return cleanText(text);
}

export function cleanText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4,5}/g;
const URL_RE = /\b(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in\/[\w-]+|github\.com\/[\w-]+|[\w-]+\.(?:dev|io|me|vercel\.app|netlify\.app|github\.io)(?:\/[\w-]*)?)\/?/gi;

/** Contact details are extracted locally (regex) so they never need to be sent to the AI provider. */
export function extractContactDetails(text) {
  const email = text.match(EMAIL_RE)?.[0] ?? null;
  const phone = (text.match(PHONE_RE) || []).map((p) => p.trim()).find((p) => p.replace(/\D/g, '').length >= 10) ?? null;
  // Emails are removed before looking for links, so the domain of "jane@portfolio.dev" is not listed as a website.
  // (Previously a global EMAIL_RE was reused with .test() in a filter: .test() keeps lastIndex between calls,
  // so the result depended on earlier items, and the filter never saw the email anyway.)
  const withoutEmails = text.replace(EMAIL_RE, ' ');
  const links = [...new Set((withoutEmails.match(URL_RE) || []).map((u) => (u.startsWith('http') ? u : `https://${u}`).replace(/\/$/, '')))]
    .slice(0, 10)
    .map((url) => ({ label: /linkedin/i.test(url) ? 'LinkedIn' : /github\.com/i.test(url) ? 'GitHub' : 'Website', url }));
  return { email, phone, links };
}

/** Remove emails and phone numbers before text leaves the machine. */
export function redactPersonalDetails(text) {
  return text.replace(EMAIL_RE, '[email]').replace(PHONE_RE, (m) => (m.replace(/\D/g, '').length >= 10 ? '[phone]' : m));
}
