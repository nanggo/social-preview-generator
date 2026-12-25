/**
 * HTML byte decoding, following the encoding sniffing order of the HTML standard.
 * https://html.spec.whatwg.org/multipage/parsing.html#determining-the-character-encoding
 */

import { isAscii, isUtf8 } from 'node:buffer';

const META_SCAN_BYTES = 1024;
const WHITESPACE = '\t\n\f\r ';

/**
 * Decode a fetched HTML body. The encoding comes from the byte order mark, then the
 * Content-Type header, then a <meta> tag, and is UTF-8 otherwise. Malformed bytes become U+FFFD.
 *
 * Unlike browsers, a page that declares a legacy encoding but is valid UTF-8 is read as UTF-8:
 * some servers send a default charset for every page, and real legacy text is rarely valid UTF-8.
 */
export function decodeHtml(body: Uint8Array, contentType?: unknown): string {
  const declared =
    createDecoder(getByteOrderMarkEncoding(body)) ??
    createDecoder(typeof contentType === 'string' ? extractCharset(contentType) : undefined) ??
    findMetaDecoder(Buffer.from(body.subarray(0, META_SCAN_BYTES)).toString('latin1'));
  const mislabelled =
    declared && !declared.encoding.startsWith('utf-') && isUtf8(body) && !isAscii(body);
  const decoder = declared && !mislabelled ? declared : new TextDecoder();

  // Decoding in one call drops windows-1252 punctuation such as the euro sign on Node 22.13 and
  // 24.11; the streaming path does not.
  return decoder.decode(body, { stream: true }) + decoder.decode();
}

function createDecoder(label: string | undefined): TextDecoder | undefined {
  if (!label) return undefined;
  try {
    return new TextDecoder(label);
  } catch {
    // Unknown label, or an encoding this Node build does not support
    return undefined;
  }
}

function getByteOrderMarkEncoding(body: Uint8Array): string | undefined {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return 'utf-8';
  if (body[0] === 0xfe && body[1] === 0xff) return 'utf-16be';
  if (body[0] === 0xff && body[1] === 0xfe) return 'utf-16le';
  return undefined;
}

/** Read the charset parameter of a Content-Type value. */
function extractCharset(contentType: string): string | undefined {
  const text = contentType.toLowerCase();
  let index = text.indexOf('charset');

  while (index !== -1) {
    index = skipWhile(text, index + 'charset'.length, WHITESPACE);
    if (text[index] === '=') {
      const start = skipWhile(text, index + 1, WHITESPACE);
      const quote = text[start];
      if (quote === '"' || quote === "'") {
        const end = text.indexOf(quote, start + 1);
        return end === -1 ? undefined : text.slice(start + 1, end);
      }
      return text.slice(start, skipUntil(text, start, `${WHITESPACE};`));
    }
    index = text.indexOf('charset', index);
  }

  return undefined;
}

/**
 * Find the first <meta> tag that declares a supported encoding.
 * The cursor only moves forward, so hostile markup cannot make the scan superlinear.
 */
function findMetaDecoder(markup: string): TextDecoder | undefined {
  const head = markup.toLowerCase();
  let index = head.indexOf('<');

  while (index !== -1) {
    if (head.startsWith('<!--', index)) {
      const close = head.indexOf('-->', index + 2);
      if (close === -1) return undefined;
      index = close;
    } else if (/[a-z/]/.test(head.charAt(index + 1))) {
      const nameEnd = skipUntil(head, index + 2, `${WHITESPACE}/>`);
      const tag = readAttributes(head, nameEnd);
      // Cut off by the scan limit: its last value may be incomplete
      if (!tag) return undefined;

      if (head.slice(index + 1, nameEnd) === 'meta') {
        const { attributes } = tag;
        const decoder = createDecoder(
          attributes.get('charset') ??
            (attributes.get('http-equiv') === 'content-type'
              ? extractCharset(attributes.get('content') ?? '')
              : undefined)
        );
        // The tag was readable as ASCII, so the page cannot really be UTF-16
        if (decoder?.encoding.startsWith('utf-16')) return new TextDecoder();
        if (decoder) return decoder;
      }
      index = tag.end;
    }
    index = head.indexOf('<', index + 1);
  }

  return undefined;
}

/** Read tag attributes up to the closing ">". Returns undefined when the tag is not closed. */
function readAttributes(
  head: string,
  start: number
): { attributes: Map<string, string>; end: number } | undefined {
  const attributes = new Map<string, string>();
  let index = skipWhile(head, start, `${WHITESPACE}/`);

  while (index < head.length && head[index] !== '>') {
    const nameEnd = skipUntil(head, index + 1, `${WHITESPACE}/>=`);
    const name = head.slice(index, nameEnd);
    let value = '';

    index = skipWhile(head, nameEnd, WHITESPACE);
    if (head[index] === '=') {
      index = skipWhile(head, index + 1, WHITESPACE);
      const quote = head[index];
      const quoted = quote === '"' || quote === "'";
      const valueStart = quoted ? index + 1 : index;
      const valueEnd = quoted
        ? head.indexOf(quote, valueStart)
        : skipUntil(head, valueStart, `${WHITESPACE}>`);
      if (valueEnd === -1) return undefined;
      value = head.slice(valueStart, valueEnd);
      index = quoted ? valueEnd + 1 : valueEnd;
    }

    if (!attributes.has(name)) attributes.set(name, value);
    index = skipWhile(head, index, `${WHITESPACE}/`);
  }

  return index < head.length ? { attributes, end: index } : undefined;
}

function skipWhile(text: string, index: number, characters: string): number {
  while (index < text.length && characters.includes(text[index])) index += 1;
  return index;
}

function skipUntil(text: string, index: number, characters: string): number {
  while (index < text.length && !characters.includes(text[index])) index += 1;
  return index;
}
