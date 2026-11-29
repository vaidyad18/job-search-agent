import * as cheerio from 'cheerio';
import { htmlToText } from './text.js';

/** Generic fallback: page title + main readable content. */
export function extractFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const meta = (p) => $(`meta[property="${p}"], meta[name="${p}"]`).attr('content')?.trim() || null;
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
    title: $('h1').first().text().trim() || meta('og:title') || $('title').text().trim() || null,
    company_name: meta('og:site_name'),
    description: text.slice(0, 40000),
    job_url: meta('og:url') || pageUrl,
    raw: { pageTitle: $('title').text().trim() || null },
  };
}
