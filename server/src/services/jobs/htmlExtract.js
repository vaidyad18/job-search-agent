import * as cheerio from 'cheerio';
import { htmlToText } from './text.js';

/** Generic fallback: page title + main readable content. */
export function extractFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const meta = (p) => $(`meta[property="${p}"], meta[name="${p}"]`).attr('content')?.trim() || null;
  const parsed = parsePageTitle(meta('og:title') || $('title').text());
  $('script,style,noscript,svg,iframe,nav,footer,header,form,aside,[role=navigation],[aria-hidden=true],.cookie,#cookie-banner').remove();
  const candidates = ['[class*="job-description"]', '[class*="jobDescription"]', '[id*="job-description"]', '[class*="posting"]', 'main', 'article', '[role=main]', 'body'];
  let text = '';
  for (const sel of candidates) {
    const t = htmlToText($(sel).first().html() || '');
    if (t.length > 300) {
      text = t;
      break;
    }
  }
  if (!text) text = htmlToText($('body').html() || '');
  return {
    source_type: 'html',
    title: $('h1').first().text().trim() || parsed.title || meta('og:title') || $('title').text().trim() || null,
    company_name: meta('og:site_name') || parsed.company,
    description: text.slice(0, 40000),
    job_url: meta('og:url') || pageUrl,
    raw: { pageTitle: $('title').text().trim() || null },
  };
}

/**
 * Split common job-page titles into { title, company }:
 * "Job Application for X at Acme" · "X at Acme" · "X @ Acme" · "Acme - X" · "X - Acme | Careers" · "X | Acme"
 */
export function parsePageTitle(raw) {
  const r = parsePageTitleRaw(raw);
  if (r.company) r.company = r.company.replace(/\s+(careers?|jobs?|job board|hiring)$/i, '').trim();
  return r;
}

function parsePageTitleRaw(raw) {
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return {};
  let m = t.match(/^(?:Job Application for\s+)?(.+?)\s+(?:at|@)\s+(.+?)(?:\s+[|–—-]\s+.*)?$/i);
  if (m) return { title: m[1].trim(), company: m[2].trim() };
  const parts = t.split(/\s+[|–—-]\s+/).map((p) => p.trim()).filter((p) => p && !/^(careers?|jobs?|job board|apply|hiring|open positions?)$/i.test(p));
  if (parts.length < 2) return {};
  const roleLike = (p) => /\b(engineer|developer|manager|lead|architect|scientist|analyst|designer|intern|sde|swe|devops|sre|director|specialist)\b/i.test(p);
  if (roleLike(parts[0]) && !roleLike(parts[1])) return { title: parts[0], company: parts[1] };
  if (roleLike(parts[1]) && !roleLike(parts[0])) return { title: parts[1], company: parts[0] };
  return {};
}
