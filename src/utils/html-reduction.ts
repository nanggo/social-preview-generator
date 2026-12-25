import type { DefaultTreeAdapterTypes, Token } from 'parse5';
import { MAX_TEXT_LENGTH } from '../constants/security';
import { ErrorType, PreviewGeneratorError } from '../types';

type Node = DefaultTreeAdapterTypes.Node;
type TextField = 'title' | 'post' | 'entry' | 'heading' | 'link' | 'description';

interface TextElement {
  fields: TextField[];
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
/** Bound the number of fallback image URLs checked. */
const MAX_IMAGES = 5_000;
/** Titles and descriptions are joined and then cut, so real pages do not need more. */
const MAX_TEXT_ELEMENTS = 5_000;
/** Leaves room for whitespace that is only removed after scraping. */
const MAX_ELEMENT_TEXT_LENGTH = 5 * MAX_TEXT_LENGTH;
/** Nested titles repeat the text inside them. */
const MAX_TOTAL_TEXT_LENGTH = 10 * MAX_ELEMENT_TEXT_LENGTH;

const META_FIELDS = new Map([
  ['og:title', 'ogTitle'],
  ['og:description', 'ogDescription'],
  ['og:site_name', 'ogSiteName'],
  ['application-name', 'applicationName'],
  ['og:locale', 'ogLocale'],
  ['og:article:published_time', 'ogArticlePublishedTime'],
  ['twitter:title', 'twitterTitle'],
  ['twitter:description', 'twitterDescription'],
  ['twitter:creator', 'twitterCreator'],
  ['twitter:site', 'twitterSite'],
  ['article:author', 'articleAuthor'],
  ['article:published_time', 'articlePublishedTime'],
  ['published_time', 'publishedTime'],
  ['author', 'author'],
  ['dc.title', 'dcTitle'],
  ['dc.description', 'dcDescription'],
  ['dc.creator', 'dcCreator'],
  ['dc.date', 'dcDate'],
]);
const IMAGE_FIELDS = new Set([
  'og:image:secure_url',
  'og:image',
  'og:image:url',
  'og:image:width',
  'og:image:height',
  'twitter:image',
  'twitter:image:src',
  'twitter:image:width',
  'twitter:image:height',
]);
const ICON_KEYS = [
  'shortcut icon',
  'icon',
  'mask-icon',
  'apple-touch-icon',
  'image/png',
  'image/ico',
  'image/x-icon',
];

function attribute(attrs: Token.Attribute[], key: string): string {
  return attrs.find((attr) => attr.name === key)?.value ?? '';
}

/** Read only the metadata used by the renderer, keeping HTML fallbacks separate from declared tags. */
export async function readHtmlMetadata(html: string): Promise<Record<string, unknown>> {
  if (!html) throw new Error('Empty HTML response');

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

  const fields: Record<string, string | string[] | undefined> = {};
  const images = new Map<string, string[]>();
  const icons = new Map<string, string>();
  let metaTitle: string | undefined;
  let metaDescription: string | undefined;
  let itemDescription: string | undefined;
  let language: string | undefined;
  let itemLanguage: string | undefined;
  let appIcon: string | undefined;
  let imageCount = 0;
  let text = '';
  let openHeadings = 0;
  const ranges: TextElement[] = [];
  const textFields = new WeakMap<Token.Attribute[], TextField[]>();
  const pending: Array<Node | TextElement> = [document];

  // Record offsets on entry and exit. Slicing here for every ancestor would be quadratic.
  for (let node = pending.pop(); node; node = pending.pop()) {
    if ('fields' in node) {
      node.end = text.length;
      if (node.fields.includes('heading')) openHeadings--;
      continue;
    }
    if (isTextNode(node)) {
      text += node.value.replace(/\s+/g, ' ');
      continue;
    }
    if (isElementNode(node)) {
      const { tagName, attrs, parentNode } = node;
      const attr = (key: string) => attribute(attrs, key);
      if (parentNode === document) {
        language = attr('lang');
      } else if (tagName === 'meta') {
        const property = attr('property');
        const name = attr('name');
        const key = (property || name).toLowerCase();
        const content = attr('content');
        const value = content || attr('value');
        const field = META_FIELDS.get(key);
        if (field && value.trim()) fields[field] = value;
        if (IMAGE_FIELDS.has(key)) {
          const values = images.get(key) ?? [];
          if (values.length < 10) values.push(value);
          images.set(key, values);
        }
        if (parentNode?.nodeName === 'head' && content.trim()) {
          if (name.toLowerCase() === 'title') metaTitle ??= content;
          if (name.toLowerCase() === 'description') metaDescription ??= content;
          if (attr('itemprop') === 'description') itemDescription ??= content;
          if (attr('itemprop') === 'inLanguage') itemLanguage ??= content;
          if (property.includes('appIcon')) appIcon ??= content;
        }
      } else if (tagName === 'link') {
        const rel = attr('rel').toLowerCase();
        const type = attr('type').toLowerCase();
        for (const key of ICON_KEYS) {
          if (key === (key.includes('/') ? type : rel) && !icons.has(key) && attr('href').trim())
            icons.set(key, attr('href'));
        }
      } else if (tagName === 'img' && !fields.htmlImage && ++imageCount <= MAX_IMAGES) {
        const src = attr('src');
        if (isFallbackImage(src)) fields.htmlImage = src;
      }

      if (
        ranges.length < MAX_TEXT_ELEMENTS &&
        (attrs.length || tagName === 'title' || tagName === 'a')
      ) {
        // Reopened formatting elements share their attributes, including potentially huge classes.
        let targets = textFields.get(attrs);
        if (!targets) {
          targets = classifyText(tagName, attrs);
          textFields.set(attrs, targets);
        }
        if (tagName === 'a' && openHeadings) targets = [...targets, 'link'];
        if (targets.length) {
          const range = { fields: targets, start: text.length, end: text.length };
          if (targets.includes('heading')) openHeadings++;
          pending.push(range);
          ranges.push(range);
        }
      }
    }
    if ('content' in node) pending.push(node.content);
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        pending.push(node.childNodes[index]);
      }
    }
  }

  const parts: Record<TextField, string[]> = {
    title: [],
    post: [],
    entry: [],
    heading: [],
    link: [],
    description: [],
  };
  let remaining = MAX_TOTAL_TEXT_LENGTH;
  for (const range of ranges) {
    const length = Math.min(range.end - range.start, MAX_ELEMENT_TEXT_LENGTH, remaining);
    remaining -= length;
    const value = text.slice(range.start, range.start + length);
    for (const field of range.fields) parts[field].push(value);
    if (!remaining) break;
  }

  fields.htmlTitle =
    parts.title[0] ||
    metaTitle ||
    parts.post.join('') ||
    parts.entry.join('') ||
    parts.link.join('') ||
    parts.heading.join('') ||
    undefined;
  fields.htmlDescription =
    metaDescription || itemDescription || parts.description.join('') || undefined;
  fields.ogLocale ||= language || itemLanguage || undefined;
  fields.favicon = ICON_KEYS.map((key) => icons.get(key)).find(Boolean) || appIcon;
  fields.ogImage = rankImages(images, 'og:image', [
    'og:image:secure_url',
    'og:image',
    'og:image:url',
  ]);
  fields.twitterImage = rankImages(images, 'twitter:image', ['twitter:image', 'twitter:image:src']);
  return fields;
}

/** The parser keeps track of only three open formatting tags that have no attributes to tell them apart. */
function isDistinctFormatting({ tagName, attrs }: DefaultTreeAdapterTypes.Element): boolean {
  return attrs.length > 0 && FORMATTING_TAGS.has(tagName);
}

function classifyText(tag: string, attrs: Token.Attribute[]): TextField[] {
  const fields: TextField[] = [];
  if (tag === 'title') fields.push('title');
  const classes = attribute(attrs, 'class');
  if (/(?:^|\s)post-title(?:\s|$)/.test(classes)) fields.push('post');
  if (/(?:^|\s)entry-title(?:\s|$)/.test(classes)) fields.push('entry');
  if (tag === 'h1' && /title/i.test(classes)) fields.push('heading');
  if (attribute(attrs, 'id') === 'description') fields.push('description');
  return fields;
}

function isFallbackImage(src: string): boolean {
  if (!/^https?:\/\//i.test(src) || !URL.canParse(src)) return false;
  return /\.(apng|bmp|gif|ico|cur|jpg|jpeg|jfif|pjpeg|pjp|png|svg|tif|tiff|webp)$/.test(
    src.split('?', 1)[0]
  );
}

/** Preserve media selection: prefer GIFs, then the largest declared dimension, then page order. */
function rankImages(
  images: Map<string, string[]>,
  prefix: string,
  keys: string[]
): string[] | undefined {
  const widths = images.get(prefix + ':width');
  const heights = images.get(prefix + ':height');
  // Keep alternatives until the caller can validate them against the final page URL.
  const ranked = keys.flatMap((key) =>
    (images.get(key) ?? [])
      .map((url, index) => ({
        url,
        gif: Number(/\.gif$/i.test(url)),
        size: Math.max(Number(widths?.[index]) || 0, Number(heights?.[index]) || 0),
      }))
      .filter((image) => image.url.trim())
      .sort((a, b) => b.gif - a.gif || b.size - a.size)
      .map((image) => image.url)
  );
  return ranked.length ? ranked : undefined;
}
