import ogs from 'open-graph-scraper';
import { describe, expect, it } from 'vitest';
import { ErrorType } from '../../src/types';
import { reduceHtml } from '../../src/utils/html-reduction';

const repeat = (count: number, markup: string): string => markup.repeat(count);
const formattingTags = (count: number): string =>
  Array.from({ length: count }, (_, index) => `<b a${index}>`).join('');

/** What the scraper finds, without the charset, which it detects from the whole page. */
async function scrape(html: string): Promise<Record<string, unknown>> {
  const { result } = await ogs({ html });
  const { result: declared } = await ogs({ html, onlyGetOpenGraphInfo: true });
  const { charset: _charset, ogImage, ...fields } = result;
  return { ...fields, ogImage: ogImage?.map(({ url }) => url), declared };
}

describe('reduceHtml', () => {
  it.each([
    [
      'the title',
      '<title>A &amp; B &amp;lt;i&amp;gt; &lt;b&gt;</title>',
      { ogTitle: 'A & B &lt;i&gt; <b>' },
    ],
    [
      'ampersands',
      '<title>&&amp;&amp;#38;</title><img src="http://a.co/b.png?&\'&quot;&">',
      { ogTitle: '&&&#38;', ogImage: ['http://a.co/b.png?&\'"&'] },
    ],
    [
      'the first of several titles',
      '<title>a</title><svg><title>b</title></svg>',
      { ogTitle: 'a' },
    ],
    ['a title with elements in it', '<svg><title>a<g>b</g></title></svg>', { ogTitle: 'ab' }],
    ['a meta title', '<head><meta name="title" content="a &quot;b&quot;">', { ogTitle: 'a "b"' }],
    [
      'no meta title outside the head',
      '<body><meta name="title" content="a">',
      { ogTitle: undefined },
    ],
    [
      'a post title',
      '<p class="x post-title">a <b>b</b></p><p class="post-title">c',
      { ogTitle: 'a bc' },
    ],
    [
      'nested post titles',
      '<p class="post-title">a<i class="post-title">b</i>',
      { ogTitle: 'abb' },
    ],
    [
      'a post title in a template',
      '<template><p class="post-title">a</p></template>',
      { ogTitle: 'a' },
    ],
    ['an entry title', '<div class="entry-title">a</div>', { ogTitle: 'a' }],
    [
      'a post title after an empty title',
      '<svg><title></title></svg><p class="post-title">a',
      { ogTitle: 'a' },
    ],
    [
      'a title that is a post title',
      '<title class="post-title">a</title><meta name="description" content="b">',
      { ogTitle: 'a', ogDescription: 'b' },
    ],
    ['a similar class name', '<div class="post-titles">a</div>', { ogTitle: undefined }],
    [
      'links in a heading',
      '<h1 class="Page-Title">a <a>b</a> <a>c</a></h1><a>d</a>',
      { ogTitle: 'bc' },
    ],
    ['a heading', '<h1 class="Page-Title">a</h1><h1>b</h1>', { ogTitle: 'a' }],
    ['a heading without a title class', '<h1 class="x">a</h1>', { ogTitle: undefined }],
    [
      'a heading and a description',
      '<h1 class="title">a</h1><p id="description">b</p><p id="x">c</p>',
      { ogTitle: 'a', ogDescription: 'b' },
    ],
    ['a meta description', '<head><meta name="description" content="a">', { ogDescription: 'a' }],
    [
      'a description by itemprop',
      '<head><meta itemprop="description" content="a">',
      { ogDescription: 'a' },
    ],
    [
      'a description by id',
      '<h1 id="description" class="title">a</h1>',
      { ogTitle: 'a', ogDescription: 'a' },
    ],
    [
      'images',
      '<img src="/a.png"><img src="http://a.co/b.png?c&amp;d"><image src="http://a.co/e.png">',
      {
        ogImage: ['http://a.co/b.png?c&d', 'http://a.co/e.png'],
      },
    ],
    ['the language', '<html lang="ko"><svg><html lang="en">', { ogLocale: 'ko' }],
    [
      'the language by itemprop',
      '<head><meta itemprop="inLanguage" content="ko">',
      { ogLocale: 'ko' },
    ],
    [
      'favicons',
      '<link rel="icon" href="/a"><body><link rel="shortcut icon" href="/b">',
      { favicon: '/b' },
    ],
    ['a favicon by type', '<link type="image/png" href="/a">', { favicon: '/a' }],
    ['an app icon', '<head><meta property="al:ios:appIcon" content="/a">', { favicon: '/a' }],
    [
      'declared metadata',
      `<title>a</title><meta property="OG:Title" content="b"><meta name="설명" property="og:description" value="c">
      <body><meta property="" name="twitter:title" content="d"><meta property="og:image" content="/e"><meta property="og:image:width" content="9">`,
      {
        ogTitle: 'b',
        ogDescription: 'c',
        twitterTitle: 'd',
        ogImage: ['/e'],
      },
    ],
    [
      'long text in other scripts',
      `<head><meta property="og:title" content="${repeat(300, '가')}">`,
      { ogTitle: repeat(300, '가') },
    ],
    [
      'addresses in other scripts',
      '<link rel="icon" href="/가"><img src="http://a.co/가.png">',
      { favicon: '/가', ogImage: ['http://a.co/가.png'] },
    ],
    [
      'the order of a template in the head',
      '<head><template><meta property="og:title" content="a"><link rel="icon" href="/a"></template><meta property="og:title" content="b"><link rel="icon" href="/b">',
      { ogTitle: 'b', favicon: '/a' },
    ],
    [
      'the last of repeated names',
      '<meta name="author" content="a"><meta name="author" content="b">',
      { author: 'b' },
    ],
    [
      'text that only looks like markup',
      '<!--<title>a</title>--><script>"<title>b</title>"</script><p title="<title>c</title>">',
      { ogTitle: undefined },
    ],
  ])('keeps %s', async (_, html, expected) => {
    const original = await scrape(html);
    const found = Object.fromEntries(Object.keys(expected).map((key) => [key, original[key]]));

    expect(found).toEqual(expected);
    expect(await scrape(await reduceHtml(html))).toEqual(original);
  });

  it('writes nothing that parser versions read differently', async () => {
    const article = '<svg><desc><table><tr><td><p class="entry-title">a<img src="/b"><p>c';

    await expect(reduceHtml(article)).resolves.toBe(
      '<html><head></head><body><div class="entry-title">a</div><img src="/b"></body></html>'
    );
    // parse5 7 reads the rest of these pages as markup
    for (const prefix of ['<math><mi><i></mi><title>', '<svg><title><g></title><style>']) {
      const reduced = await reduceHtml(`${prefix}<img src="/a"><div class="post-title">`);
      expect(reduced).not.toMatch(/<img|<div/);
    }
  });

  it('returns an empty page as it is, so that the scraper rejects it', async () => {
    await expect(reduceHtml('')).resolves.toBe('');
  });

  describe('with pages that are slow to scrape', () => {
    it.each([
      ['deep nesting', repeat(100_000, '<div>')],
      ['many elements', repeat(200_000, '<br>')],
      ['formatting in deep nesting', repeat(20_000, '<div>') + repeat(20_000, '<b>a</b>')],
      ['many paragraphs with formatting', repeat(50_000, '<p><b class="x">a</b></p>')],
      [
        'long classes on reopened formatting',
        `<p><b class="${repeat(250_000, 'a ')}">` + repeat(50_000, '<p>b'),
      ],
      ['unmatched end tags in deep nesting', repeat(2_000, '<span>') + repeat(100_000, '</x>')],
      ['content directly in a table', '<table>' + repeat(50_000, 'a<br>')],
      ['content moved into reopened formatting', '<b><p>' + repeat(50_000, '<br>') + '</b>'],
      [
        'many attributes',
        `<p ${Array.from({ length: 50_000 }, (_, index) => `a${index}`).join(' ')}>`,
      ],
    ])('drops %s', async (_, html) => {
      await expect(reduceHtml(html)).resolves.toBe('<html><head></head><body></body></html>');
    });

    it('drops other attributes', async () => {
      const attributes = Array.from({ length: 50_000 }, (_, index) => `a${index}`).join(' ');
      expect(await reduceHtml(`<meta ${attributes} name="b">`)).toContain(
        '<head><meta name="b"></head>'
      );
    });

    it('collapses whitespace', async () => {
      const reduced = await reduceHtml(`<title>a${repeat(100_000, ' \n')}b</title>`);
      expect(reduced).toContain('<title>a b</title>');
    });

    it('keeps the first images', async () => {
      const reduced = await reduceHtml(repeat(6_000, '<img src="/a">'));
      expect(reduced.match(/<img /g)).toHaveLength(5_000);
    });

    it('keeps the start of long and nested titles', async () => {
      const long = await reduceHtml(
        `<title>${repeat(300_000, 'a')}</title><p class="post-title">b`
      );
      expect(long).toBe(
        `<html><head><title>${repeat(50_000, 'a')}</title></head><body><div class="post-title">b</div></body></html>`
      );

      const nested = await reduceHtml(
        repeat(10_000, '<div class="post-title">') + repeat(100_000, 'a')
      );
      expect(nested.match(/<div /g)).toHaveLength(5_000);
      expect(nested.match(/a{100}/g)).toHaveLength(5_000);

      const links = await reduceHtml('<h1 class="title"><svg>' + repeat(10_000, '<a>'));
      expect(links.match(/<a>/g)).toHaveLength(4_999);
    });

    it('does not copy the attributes of reopened formatting', async () => {
      const html = `<p><b class="post-title ${repeat(100_000, 'a')}">` + repeat(1_000, '<p>b');
      expect((await reduceHtml(html)).length).toBeLessThan(100_000);
    });

    it('shortens names that the scraper compares with every known one', async () => {
      const reduced = await reduceHtml(
        `<meta name="${repeat(200, 'a')}"><meta property="${repeat(3, '\u0130')}">`
      );
      expect(reduced).toContain(`<meta name="${repeat(100, 'a')}"><meta property="???">`);
    });

    it.each([
      ['reopened formatting that multiplies', '<p>' + formattingTags(20) + repeat(30_000, '<p>a')],
      ['many different open formatting tags', formattingTags(20_000)],
    ])('rejects %s', async (_, html) => {
      await expect(reduceHtml(html)).rejects.toMatchObject({
        type: ErrorType.FETCH_ERROR,
        message: 'HTML structure is too complex',
      });
    });
  });
});
