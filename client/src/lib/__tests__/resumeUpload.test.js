import { describe, it, expect } from 'vitest';
import { RESUME_MAX_BYTES, RESUME_MAX_LABEL, resumeFileProblem } from '../resumeUpload.js';

// R1.3: the browser refuses a resume it knows the server would refuse, with a reason, and never trims it.
describe('resume upload rules', () => {
  const file = (name, size) => ({ name, size });
  it('accepts PDF, DOCX and TXT up to and including 4 MB', () => {
    expect(RESUME_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(RESUME_MAX_LABEL).toBe('4 MB');
    for (const n of ['cv.pdf', 'CV.DOCX', 'cv.txt']) expect(resumeFileProblem(file(n, 1000))).toBe(null);
    expect(resumeFileProblem(file('cv.pdf', RESUME_MAX_BYTES))).toBe(null);
  });
  it('refuses a larger file with its size, and other types, empty files or no file', () => {
    expect(resumeFileProblem(file('cv.pdf', RESUME_MAX_BYTES + 1))).toBe('This file is too large (4.1 MB). Resumes can be up to 4 MB.');
    expect(resumeFileProblem(file('cv.pdf', 6 * 1024 * 1024))).toBe('This file is too large (6.0 MB). Resumes can be up to 4 MB.');
    expect(resumeFileProblem(file('cv.png', 10))).toBe('Only PDF, DOCX or TXT resumes are supported.');
    expect(resumeFileProblem(file('cv.pdf.exe', 10))).toBe('Only PDF, DOCX or TXT resumes are supported.');
    expect(resumeFileProblem(file('cv.txt', 0))).toBe('This file is empty.');
    expect(resumeFileProblem(null)).toBe('Choose a file to upload.');
  });
});
