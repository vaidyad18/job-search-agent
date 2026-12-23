/**
 * R1.3: resume upload rules, checked in the browser before sending (the server checks again). 4 MB keeps a whole upload,
 * multipart overhead included, under Vercel's 4.5 MB request limit. A file is never truncated: it is refused with a reason.
 */
export const RESUME_MAX_BYTES = 4 * 1024 * 1024;
export const RESUME_MAX_LABEL = '4 MB';
export const RESUME_EXTENSIONS = ['.pdf', '.docx', '.txt'];

/** A message saying why this file can't be uploaded, or null when it can. */
export function resumeFileProblem(file) {
  if (!file) return 'Choose a file to upload.';
  const name = String(file.name || '').toLowerCase();
  if (!RESUME_EXTENSIONS.some((ext) => name.endsWith(ext))) return 'Only PDF, DOCX or TXT resumes are supported.';
  if (file.size === 0) return 'This file is empty.';
  // Rounded up, so a file just over the limit never reads as "4.0 MB".
  if (file.size > RESUME_MAX_BYTES) return `This file is too large (${(Math.ceil((file.size / (1024 * 1024)) * 10) / 10).toFixed(1)} MB). Resumes can be up to ${RESUME_MAX_LABEL}.`;
  return null;
}
