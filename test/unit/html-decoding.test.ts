import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractMetadata } from '../../src/core/metadata-extractor';
import * as secureAgent from '../../src/utils/enhanced-secure-agent';
import { decodeHtml } from '../../src/utils/html-decoding';

// Node cannot encode these charsets, so the fixtures are literal bytes.
const KOREAN = { text: '한글 제목', bytes: Buffer.from('c7d1b1db20c1a6b8f1', 'hex') };
// The katakana "so" ends in 0x5c, the ASCII backslash.
const JAPANESE = {
  text: '日本語のソース',
  bytes: Buffer.from('93fa967b8cea82cc835c815b8358', 'hex'),
};
const CHINESE = { text: '中文标题', bytes: Buffer.from('d6d0cec4b1eacce2', 'hex') };

function concat(...parts: Array<string | Buffer>): Buffer {
  return Buffer.concat(parts.map(part => (typeof part === 'string' ? Buffer.from(part) : part)));
}

describe('decodeHtml', () => {
  describe.each([
    { charset: 'EUC-KR', ...KOREAN },
    { charset: 'Shift_JIS', ...JAPANESE },
    { charset: 'GBK', ...CHINESE },
  ])('$charset', ({ charset, text, bytes }) => {
    it('uses the Content-Type header', () => {
      expect(decodeHtml(concat('<title>', bytes), `text/html; charset=${charset}`)).toBe(
        `<title>${text}`
      );
    });

    it.each([
      `<meta charset="${charset}">`,
      `<META content='text/html; charset=${charset}' HTTP-EQUIV=Content-Type />`,
    ])('uses %s', meta => {
      const head = `<!DOCTYPE html><html lang="x"><head>${meta}<title>`;
      expect(decodeHtml(concat(head, bytes), 'text/html')).toBe(`${head}${text}`);
    });
  });

  it.each([
    'text/html;charset="euc-kr"',
    "text/html; charset='EUC-KR'",
    'Text/HTML; version=1; CHARSET = ks_c_5601-1987 ; level=1',
  ])('reads the header %s ahead of a conflicting meta tag', contentType => {
    const html = concat('<meta charset="gbk">', KOREAN.bytes);
    expect(decodeHtml(html, contentType)).toBe(`<meta charset="gbk">${KOREAN.text}`);
  });

  it.each([
    { name: 'UTF-8', bytes: concat('\ufeff<meta charset="gbk">제목') },
    { name: 'UTF-16LE', bytes: Buffer.from('\ufeff<meta charset="gbk">제목', 'utf16le') },
    { name: 'UTF-16BE', bytes: Buffer.from('\ufeff<meta charset="gbk">제목', 'utf16le').swap16() },
  ])('prefers a $name byte order mark to the header and meta tag', ({ bytes }) => {
    expect(decodeHtml(bytes, 'text/html; charset=euc-kr')).toBe('<meta charset="gbk">제목');
  });

  it('falls through unknown labels to the next source', () => {
    const meta = '<meta charset="nope"><meta charset="euc-kr">';
    for (const contentType of ['text/html; charset=nope', 'text/html; charset=', undefined]) {
      expect(decodeHtml(concat(meta, KOREAN.bytes), contentType)).toBe(`${meta}${KOREAN.text}`);
    }
    expect(decodeHtml(concat('<meta charset="utf-7">제목'), 'text/html; charset=nope')).toBe(
      '<meta charset="utf-7">제목'
    );
  });

  it.each(['utf-16', 'utf-16le', 'UTF-16BE'])('treats a meta tag claiming %s as UTF-8', charset => {
    const html = `<meta charset="${charset}"><title>제목</title>`;
    expect(decodeHtml(concat(html))).toBe(html);
  });

  it.each([
    { name: 'in a comment', head: '<!-- > <meta charset="euc-kr"> -->' },
    { name: 'in another attribute', head: `<a title='<meta charset="euc-kr">'>` },
    { name: 'without http-equiv', head: '<meta name="x" content="text/html; charset=euc-kr">' },
    { name: 'past the first 1024 bytes', head: `${' '.repeat(1024)}<meta charset="euc-kr">` },
    // Truncated, this label would read as the different encoding iso-8859-1.
    { name: 'cut off at 1024 bytes', head: `${' '.repeat(1000)}<meta charset=iso-8859-15>` },
  ])('ignores a declaration $name', ({ head }) => {
    expect(decodeHtml(concat(head, '제목'))).toBe(`${head}제목`);
  });

  it('resumes after comments and tags that precede the declaration', () => {
    const head = '<!--><br/><p a=1 b = "2>" c></p>1 < 2 <meta name=x charset=euc-kr>';
    expect(decodeHtml(concat(head, KOREAN.bytes))).toBe(`${head}${KOREAN.text}`);
  });

  it.each([
    { name: 'plain', bytes: concat('<title>제목 😀</title>') },
    { name: 'byte order mark', bytes: concat('\ufeff제목') },
    { name: 'double byte order mark', bytes: concat('\ufeff\ufeff제목') },
    { name: 'malformed', bytes: Buffer.from('41ff80eda0bdf09f98c0afe28241', 'hex') },
    { name: 'empty', bytes: Buffer.alloc(0) },
  ])('decodes $name UTF-8 as axios responseType "text" did', ({ bytes }) => {
    const expected = bytes.toString('utf8').replace(/^\ufeff/, '');
    expect(decodeHtml(bytes)).toBe(expected);
    expect(decodeHtml(bytes, 'text/html; charset=utf-8')).toBe(expected);
  });

  it.each(['windows-1252', 'iso-8859-1', 'us-ascii'])('keeps %s punctuation', charset => {
    const bytes = Buffer.from('4974927320938035942097208c75', 'hex');
    expect(decodeHtml(bytes, `text/html; charset=${charset}`)).toBe('It\u2019s \u201c€5\u201d — Œu');
  });

  it.each(['iso-8859-1', 'euc-kr'])('reads a UTF-8 page mislabelled as %s as UTF-8', charset => {
    const html = `<meta charset="${charset}"><title>한글 제목 – café</title>`;
    expect(decodeHtml(concat(html))).toBe(html);
    expect(decodeHtml(concat(html), `text/html; charset=${charset}`)).toBe(html);
  });

  it('decodes ISO-2022-JP, whose bytes are all ASCII', () => {
    const bytes = Buffer.from('1b2442467c4b5c1b2842', 'hex');
    expect(decodeHtml(bytes, 'text/html; charset=iso-2022-jp')).toBe('日本');
  });

  it('replaces malformed bytes instead of throwing', () => {
    expect(decodeHtml(concat(KOREAN.bytes, Buffer.from([0xc7])), 'text/html; charset=euc-kr')).toBe(
      `${KOREAN.text}\ufffd`
    );
  });
});

describe('extractMetadata with undecoded response bytes', () => {
  afterEach(() => vi.restoreAllMocks());

  function mockResponse(data: unknown, contentType: string): void {
    vi.spyOn(axios, 'get').mockResolvedValue({ data, headers: { 'content-type': contentType } });
    vi.spyOn(secureAgent, 'validateRequestSecurity').mockResolvedValue({
      allowed: true,
      allowedIPs: [],
      blockedIPs: [],
    });
  }

  it('decodes the declared charset', async () => {
    const html = concat(
      '<head><meta charset="euc-kr"><title>', KOREAN.bytes, '</title>',
      '<meta property="og:description" content="', KOREAN.bytes, '"></head>'
    );

    mockResponse(html, 'text/html');
    await expect(extractMetadata('https://euc-kr.example/buffer')).resolves.toMatchObject({
      title: KOREAN.text,
      description: KOREAN.text,
    });

    mockResponse(new Uint8Array(html).buffer, 'text/html');
    await expect(extractMetadata('https://euc-kr.example/array-buffer')).resolves.toMatchObject({
      title: KOREAN.text,
    });
  });

  it('sanitizes control characters that only appear after decoding', async () => {
    // 0xfe is a right-to-left mark in windows-1256.
    const html = concat('<title>A', Buffer.from([0xfe]), 'B', Buffer.from([0xc7]), '</title>');
    mockResponse(html, 'text/html; charset=windows-1256');

    const { title } = await extractMetadata('https://windows-1256.example');
    expect(title).toBe('AB\u0627');
  });

  it('rejects a body that is neither text nor bytes', async () => {
    mockResponse({ title: 'JSON' }, 'text/html');

    await expect(extractMetadata('https://object.example')).rejects.toMatchObject({
      type: 'FETCH_ERROR',
      message: 'Failed to fetch data',
    });
  });
});
