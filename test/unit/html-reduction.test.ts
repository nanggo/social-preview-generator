import { describe, expect, it } from 'vitest';
import { ErrorType } from '../../src/types';
import { readHtmlMetadata } from '../../src/utils/html-reduction';

const repeat = (count: number, markup: string): string => markup.repeat(count);
const formattingTags = (count: number): string =>
  Array.from({ length: count }, (_, index) => `<b a${index}>`).join('');

describe('readHtmlMetadata', () => {
  it.each([
    [
      'the title',
      '<title>A &amp; B &amp;lt;i&amp;gt; &lt;b&gt;</title>',
      { htmlTitle: 'A & B &lt;i&gt; <b>' },
    ],
    [
      'ampersands',
      '<title>&&amp;&amp;#38;</title><img src="http://a.co/b.png?&\'&quot;&">',
      { htmlTitle: '&&&#38;', htmlImage: 'http://a.co/b.png?&\'"&' },
    ],
    [
      'the first of several titles',
      '<title>a</title><svg><title>b</title></svg>',
      { htmlTitle: 'a' },
    ],
    ['a title with elements in it', '<svg><title>a<g>b</g></title></svg>', { htmlTitle: 'ab' }],
    ['a meta title', '<head><meta name="title" content="a &quot;b&quot;">', { htmlTitle: 'a "b"' }],
    [
      'no meta title outside the head',
      '<body><meta name="title" content="a">',
      { htmlTitle: undefined },
    ],
    [
      'a post title',
      '<p class="x post-title">a <b>b</b></p><p class="post-title">c',
      { htmlTitle: 'a bc' },
    ],
    [
      'nested post titles',
      '<p class="post-title">a<i class="post-title">b</i>',
      { htmlTitle: 'abb' },
    ],
    [
      'a post title in a template',
      '<template><p class="post-title">a</p></template>',
      { htmlTitle: 'a' },
    ],
    ['an entry title', '<div class="entry-title">a</div>', { htmlTitle: 'a' }],
    [
      'a post title after an empty title',
      '<svg><title></title></svg><p class="post-title">a',
      { htmlTitle: 'a' },
    ],
    [
      'a title that is a post title',
      '<title class="post-title">a</title><meta name="description" content="b">',
      { htmlTitle: 'a', htmlDescription: 'b' },
    ],
    ['a similar class name', '<div class="post-titles">a</div>', { htmlTitle: undefined }],
    [
      'links in a heading',
      '<h1 class="Page-Title">a <a>b</a> <a>c</a></h1><a>d</a>',
      { htmlTitle: 'bc' },
    ],
    ['a heading', '<h1 class="Page-Title">a</h1><h1>b</h1>', { htmlTitle: 'a' }],
    ['a heading without a title class', '<h1 class="x">a</h1>', { htmlTitle: undefined }],
    [
      'a heading and a description',
      '<h1 class="title">a</h1><p id="description">b</p><p id="x">c</p>',
      { htmlTitle: 'a', htmlDescription: 'b' },
    ],
    ['a meta description', '<head><meta name="description" content="a">', { htmlDescription: 'a' }],
    [
      'a description by itemprop',
      '<head><meta itemprop="description" content="a">',
      { htmlDescription: 'a' },
    ],
    [
      'a description by id',
      '<h1 id="description" class="title">a</h1>',
      { htmlTitle: 'a', htmlDescription: 'a' },
    ],
    [
      'images',
      '<img src="/a.png"><img src="http://a.co/b.png?c&amp;d"><image src="http://a.co/e.png">',
      {
        htmlImage: 'http://a.co/b.png?c&d',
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
      { favicon: '/가', htmlImage: 'http://a.co/가.png' },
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
      { htmlTitle: undefined },
    ],
    [
      'competing image aliases and dimensions',
      `<meta property="og:image" content="ordinary.png">
       <meta property="og:image:secure_url" content="small.png">
       <meta property="og:image:width" content="30">
       <meta property="og:image:secure_url" content="large.png">
       <meta property="og:image:width" content="1200">
       <meta name="twitter:image:src" content="card.jpg">`,
      { ogImage: ['large.png', 'small.png', 'ordinary.png'], twitterImage: ['card.jpg'] },
    ],
    [
      'site and article fields',
      `<meta property="og:site_name" content="Example">
       <meta property="article:published_time" content="2026-02-04">
       <meta property="article:author" content="Author">
       <meta name="dc.creator" content="Editor">`,
      {
        ogSiteName: 'Example',
        articlePublishedTime: '2026-02-04',
        articleAuthor: 'Author',
        dcCreator: 'Editor',
      },
    ],
  ])('keeps %s', async (_, html, expected) => {
    const fields = await readHtmlMetadata(html);
    expect(Object.fromEntries(Object.keys(expected).map((key) => [key, fields[key]]))).toEqual(
      expected
    );
  });

  it('reads malformed pages using the pinned parser', async () => {
    const article = '<svg><desc><table><tr><td><p class="entry-title">a<img src="/b"><p>c';
    await expect(readHtmlMetadata(article)).resolves.toMatchObject({ htmlTitle: 'a' });
    for (const prefix of ['<math><mi><i></mi><title>', '<svg><title><g></title><style>']) {
      const fields = await readHtmlMetadata(
        `${prefix}<img src="https://example.org/a.jpg"><div class="post-title">`
      );
      expect(fields.htmlImage).toBeUndefined();
    }
  });

  it('rejects an empty response', async () => {
    await expect(readHtmlMetadata('')).rejects.toThrow('Empty HTML response');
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
      const fields = await readHtmlMetadata(html);
      expect(Object.values(fields).every((value) => value === undefined)).toBe(true);
    });

    it('ignores unrelated attributes', async () => {
      const attributes = Array.from({ length: 50_000 }, (_, index) => `a${index}`).join(' ');
      expect(
        await readHtmlMetadata(`<meta ${attributes} name="author" content="A">`)
      ).toMatchObject({ author: 'A' });
    });

    it('collapses whitespace', async () => {
      const fields = await readHtmlMetadata(`<title>a${repeat(100_000, ' \n')}b</title>`);
      expect(fields.htmlTitle).toBe('a b');
    });

    it('bounds the search for the first usable image', async () => {
      const images = repeat(4_999, '<img src="/a">');
      const valid = '<img src="https://example.org/icon.jpg">';
      expect((await readHtmlMetadata(images + valid)).htmlImage).toBe(
        'https://example.org/icon.jpg'
      );
      expect((await readHtmlMetadata(images + '<img>' + valid)).htmlImage).toBeUndefined();
    });

    it('keeps the start of long and nested titles', async () => {
      const long = await readHtmlMetadata(
        `<title>${repeat(300_000, 'a')}</title><p class="post-title">b`
      );
      expect(long.htmlTitle).toBe(repeat(50_000, 'a'));

      const nested = await readHtmlMetadata(
        repeat(10_000, '<div class="post-title">') + repeat(100_000, 'a')
      );
      expect(nested.htmlTitle).toHaveLength(500_000);

      const links = await readHtmlMetadata('<h1 class="title"><svg>' + repeat(10_000, '<a>') + 'x');
      expect(links.htmlTitle).toHaveLength(4_999);
    });

    it('does not copy the attributes of reopened formatting', async () => {
      const html = `<p><b class="post-title ${repeat(100_000, 'a')}">` + repeat(1_000, '<p>b');
      expect((await readHtmlMetadata(html)).htmlTitle).toHaveLength(1_000);
    });

    it('ignores unrecognized metadata names', async () => {
      const fields = await readHtmlMetadata(
        `<meta name="${repeat(200, 'a')}" content="a"><meta property="__proto__" content="b">`
      );
      expect(Object.values(fields).every((value) => value === undefined)).toBe(true);
    });

    it.each([
      ['reopened formatting that multiplies', '<p>' + formattingTags(20) + repeat(30_000, '<p>a')],
      ['many different open formatting tags', formattingTags(20_000)],
    ])('rejects %s', async (_, html) => {
      await expect(readHtmlMetadata(html)).rejects.toMatchObject({
        type: ErrorType.FETCH_ERROR,
        message: 'HTML structure is too complex',
      });
    });
  });
});
