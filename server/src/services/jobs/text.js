import * as cheerio from 'cheerio';

export function decodeEntities(s) {
  if (!s || !/&[a-z#0-9]+;/i.test(s)) return s || '';
  return cheerio.load(`<textarea>${s}</textarea>`)('textarea').text();
}

const BLOCK = 'p,div,section,article,li,ul,ol,h1,h2,h3,h4,h5,h6,tr,table,br,hr,header,footer,blockquote,pre';

/** HTML → readable plain text that keeps paragraph / list structure. */
export function htmlToText(html) {
  if (!html) return '';
  const $ = cheerio.load(html);
  $('script,style,noscript,svg,iframe,template').remove();
  $('li').each((_, el) => {
    $(el).prepend('• ');
  });
  $(BLOCK).each((_, el) => {
    $(el).append('\n');
  });
  $('br').replaceWith('\n');
  return $.root()
    .text()
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
