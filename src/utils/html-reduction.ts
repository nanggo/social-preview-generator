/**
 * Reduces a fetched page to the elements that metadata is read from.
 *
 * open-graph-scraper builds and searches a full DOM, and for some markup its time and memory grow far
 * faster than the page, so a page under the download limit could block the process for minutes. The
 * parse5 version it uses also depends on the installation, and versions disagree on malformed markup,
 * so measuring a page first does not tell what the scraper will build. It therefore only gets a flat,
 * well-formed page written here, which every version reads the same way.
 */

import type { DefaultTreeAdapterTypes, Token } from 'parse5';
import { MAX_TEXT_LENGTH } from '../constants/security';
import { ErrorType, PreviewGeneratorError } from '../types';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

/** An element to write with the text from `start` to `end` in it. */
interface TextElement {
  startTag: string;
  endTag: string;
  isHeading: boolean;
  start: number;
  end: number;
}

/**
 * Several times what real pages have. Formatting tags that are left open are copied into every
 * following block, so a small page can declare far more.
 */
const MAX_ELEMENTS = 400_000;
/** For each of these tags, the parser takes time that grows with how many different ones are open. */
const FORMATTING_TAGS = new Set(
  'a b big code em font i nobr s small strike strong tt u'.split(' ')
);
/** Sum over all formatting tags of how many with attributes were open around them. */
const MAX_FORMATTING_DEPTH = 100_000_000;
/** The first valid image is used, and the scraper takes much longer for each one it has to check. */
const MAX_IMAGES = 5_000;
/** Titles and descriptions are joined and then cut, so real pages do not need more. */
const MAX_TEXT_ELEMENTS = 5_000;
/** Leaves room for whitespace that is only removed after scraping. */
const MAX_ELEMENT_TEXT_LENGTH = 5 * MAX_TEXT_LENGTH;
/** Nested titles repeat the text inside them. */
const MAX_TOTAL_TEXT_LENGTH = 10 * MAX_ELEMENT_TEXT_LENGTH;
/** Longer than every name the scraper knows. */
const MAX_NAME_LENGTH = 100;
const NAME_ATTRIBUTES = new Set(['property', 'name', 'itemprop']);

/**
 * Write a page that open-graph-scraper reads the same metadata from, except that whitespace is
 * collapsed. Throws a FETCH_ERROR for a page that would take too long to parse.
 */
export async function reduceHtml(html: string): Promise<string> {
  if (!html) return html; // The scraper rejects an empty page

  const { defaultTreeAdapter, parse } = await import('parse5');
  const { isElementNode, isTextNode } = defaultTreeAdapter;
  let elementCount = 0;
  let openFormatting = 0;
  let formattingDepth = 0;
  const document = parse(html, {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(tagName, namespace, attributes) {
        elementCount++;
        if (FORMATTING_TAGS.has(tagName)) formattingDepth += openFormatting;
        if (elementCount > MAX_ELEMENTS || formattingDepth > MAX_FORMATTING_DEPTH) {
          throw new PreviewGeneratorError(ErrorType.FETCH_ERROR, 'HTML structure is too complex');
        }
        return defaultTreeAdapter.createElement(tagName, namespace, attributes);
      },
      onItemPush(element) {
        if (isDistinctFormatting(element)) openFormatting++;
      },
      onItemPop(element) {
        if (isDistinctFormatting(element)) openFormatting--;
      },
    },
  });

  let lang = '';
  let text = '';
  let imageCount = 0;
  let textElementCount = 0;
  let openHeadings = 0;
  const head: Array<string | TextElement> = [];
  const body: Array<string | TextElement> = [];
  const titleTags = new Map<Token.Attribute[], string>();

  // Nodes still to visit, last one first. A text element among them ends when its turn comes.
  const pending: Array<Node | TextElement> = [document];
  const addText = (
    target: typeof head,
    startTag: string,
    endTag: string,
    isHeading = false
  ): void => {
    if (++textElementCount > MAX_TEXT_ELEMENTS) return;
    const element = { startTag, endTag, isHeading, start: text.length, end: text.length };
    if (isHeading) openHeadings++;
    target.push(element);
    pending.push(element);
  };

  for (let node = pending.pop(); node; node = pending.pop()) {
    if ('startTag' in node) {
      node.end = text.length;
      if (node.isHeading) openHeadings--;
      continue;
    }
    if (isTextNode(node)) {
      text += node.value.replace(/\s+/g, ' ');
      continue;
    }
    if (isElementNode(node)) {
      const { tagName, attrs, parentNode } = node;

      if (parentNode === document) {
        lang = writeAttributes(attrs, ['lang']);
      } else if (tagName === 'meta') {
        const attributes = ['property', 'name', 'itemprop', 'content', 'value'];
        const meta = `<meta${writeAttributes(attrs, attributes)}>`;
        // Some are only read directly in the head, but the order matters for all
        head.push(parentNode?.nodeName === 'head' ? meta : `<template>${meta}</template>`);
      } else if (tagName === 'link') {
        head.push(`<link${writeAttributes(attrs, ['rel', 'type', 'href'])}>`);
      } else if (tagName === 'img' && ++imageCount <= MAX_IMAGES) {
        body.push(`<img${writeAttributes(attrs, ['src'])}>`);
      } else if (tagName === 'title') {
        addText(head, '<title>', '</title>');
      } else if (tagName === 'a' && openHeadings > 0) {
        addText(body, '<h1 class="title"><a>', '</a></h1>');
      }

      if (attrs.length > 0) {
        // Copies of a formatting element share its attributes, so long ones are searched once
        const titleTag = titleTags.get(attrs) ?? writeTitleTag(node);
        titleTags.set(attrs, titleTag);
        const isHeading = titleTag.startsWith('<h1');
        if (titleTag) addText(body, titleTag, isHeading ? '</h1>' : '</div>', isHeading);
      }
    }
    if ('content' in node) pending.push(node.content);
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        pending.push(node.childNodes[index]);
      }
    }
  }

  let remainingLength = MAX_TOTAL_TEXT_LENGTH;
  const write = (part: string | TextElement): string => {
    if (typeof part === 'string') return part;
    const length = Math.min(part.end - part.start, MAX_ELEMENT_TEXT_LENGTH, remainingLength);
    const content = text.slice(part.start, part.start + length);
    remainingLength -= length;
    return part.startTag + escapeHtml(content) + part.endTag;
  };
  const headHtml = head.map(write).join('').replaceAll('</template><template>', '');
  return `<html${lang}><head>${headHtml}</head><body>${body.map(write).join('')}</body></html>`;
}

/** The parser keeps track of only three open formatting tags that have no attributes to tell them apart. */
function isDistinctFormatting({ tagName, attrs }: Element): boolean {
  return attrs.length > 0 && FORMATTING_TAGS.has(tagName);
}

/** The start tag for an element that the scraper reads a title or description from, or an empty string. */
function writeTitleTag({ tagName, attrs }: Element): string {
  const className = attrs.find(({ name }) => name === 'class')?.value ?? '';
  const classes: string[] = className
    .split(/\s+/)
    .filter((name) => name === 'post-title' || name === 'entry-title');
  const isHeading = tagName === 'h1' && /title/i.test(className);
  const isDescription = attrs.some(({ name, value }) => name === 'id' && value === 'description');
  if (classes.length === 0 && !isHeading && !isDescription) return '';

  if (isHeading) classes.push('title');
  const id = isDescription ? ' id="description"' : '';
  return `<${isHeading ? 'h1' : 'div'} class="${classes.join(' ')}"${id}>`;
}

function writeAttributes(attributes: Token.Attribute[], names: string[]): string {
  return attributes
    .filter(({ name }) => names.includes(name))
    .map(({ name, value }) => {
      const written = NAME_ATTRIBUTES.has(name) ? shortenName(value) : value;
      return ` ${name}="${escapeHtml(written).replace(/"/g, '&#34;')}"`;
    })
    .join('');
}

/** The scraper compares each name with all it knows, ignoring case, which is slow for some characters. */
function shortenName(name: string): string {
  return name.slice(0, MAX_NAME_LENGTH).replace(/[^ -~]/g, '?');
}

/** Leaves an ampersand that cannot start a character reference, so that long runs do not grow. */
function escapeHtml(value: string): string {
  return value.replace(/&(?=[#a-z\d])/gi, '&amp;').replace(/</g, '&lt;');
}
