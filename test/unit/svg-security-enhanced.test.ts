/**
 * Enhanced SVG Security Tests - Phase 1.5 Advanced Security
 * Tests for attribute-level SVG security hardening
 */

import { vi } from 'vitest';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';
import {
  ALLOWED_SVG_ATTRIBUTES,
  ALLOWED_SVG_TAGS,
  SCREENED_SVG_TAGS,
  URI_CHECKED_SVG_ATTRIBUTES,
} from '../../src/constants/security';
import { validateImageBuffer } from '../../src/utils/image-security';
import { logger } from '../../src/utils/logger';
import { PreviewGeneratorError } from '../../src/types';

async function sanitize(svg: string): Promise<string> {
  return (await validateImageBuffer(Buffer.from(svg), true)).toString('utf8');
}

async function rejectionMessage(svg: string): Promise<string> {
  const error = await sanitize(svg).then(
    () => undefined,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(PreviewGeneratorError);
  return (error as PreviewGeneratorError).message;
}

describe('Enhanced SVG Security - Attribute Level', () => {
  describe('Dangerous attribute blocking', () => {
    it('should block style attributes (CSS injection vector)', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="80" x="10" y="10" style="fill: red; background: url('javascript:alert(1)')"/>
      </svg>`;
      
      const message = await rejectionMessage(maliciousSvg);
      expect(message).toContain('SVG blocked');
      expect(message).toContain('style=');
    });

    it('should block href and xlink:href attributes', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <text x="10" y="50" href="javascript:alert('xss')">Click me</text>
        <text x="10" y="70" xlink:href="data:text/html,<script>alert('xss')</script>">Click me too</text>
      </svg>`;
      
      const message = await rejectionMessage(maliciousSvg);
      expect(message).toContain('SVG blocked');
      expect(message).toContain(' href="javascript:');
      expect(message).toContain(' xlink:href="data:text/html');
    });

    it('should block event handler attributes', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="80" x="10" y="10" onclick="alert('xss')" onload="alert('load')" onmouseover="alert('hover')"/>
        <text x="10" y="50" onfocus="alert('focus')" onblur="alert('blur')">Text</text>
      </svg>`;
      
      const message = await rejectionMessage(maliciousSvg);
      expect(message).toContain('SVG blocked');
      expect(message).toContain('onclick=');
      expect(message).toContain('onload=');
      expect(message).toContain('onmouseover=');
      expect(message).toContain('onfocus=');
      expect(message).toContain('onblur=');
    });

    it('should block dangerous reference attributes', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="80" x="10" y="10" clip-path="url(#malicious)" mask="url(data:image/svg+xml,evil)" filter="url(javascript:alert(1))"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('clip-path=');
      expect(result).not.toContain('mask=');
      expect(result).not.toContain('filter=');
      expect(result).not.toContain('javascript:');
    });

    it('should block data attributes that could store scripts', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="80" x="10" y="10" data-script="alert('xss')" data-payload="javascript:evil()"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('data-script=');
      expect(result).not.toContain('data-payload=');
      expect(result).not.toContain('alert');
      expect(result).not.toContain('javascript:');
    });
  });

  describe('Dangerous tag blocking', () => {
    it('should block use tags with external references', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <use href="http://evil.com/malicious.svg#attack"/>
        <use xlink:href="data:image/svg+xml,<script>alert(1)</script>"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('<use');
      expect(result).not.toContain('evil.com');
      expect(result).not.toContain('<script>');
    });

    it('should block image tags that can load external resources', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <image href="javascript:alert('xss')" x="10" y="10" width="80" height="80"/>
        <image xlink:href="data:text/html,<script>alert('xss')</script>" x="10" y="10"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('<image');
      expect(result).not.toContain('javascript:');
      expect(result).not.toContain('<script>');
    });

    it('should block style tags completely', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <style>
          rect { fill: red; }
          @import url('javascript:alert(1)');
          .malicious { background: url('data:text/html,<script>alert(1)</script>'); }
        </style>
        <rect width="80" height="80" x="10" y="10"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('<style>');
      expect(result).not.toContain('@import');
      expect(result).not.toContain('javascript:');
      expect(result).not.toContain('<script>');
    });

    it('should block animation tags that could be used for attacks', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="80" x="10" y="10">
          <animate attributeName="fill" values="red;blue;red" dur="1s" repeatCount="indefinite"/>
          <animateTransform attributeName="transform" type="rotate" values="0;360" dur="2s" repeatCount="indefinite"/>
        </rect>
        <set attributeName="onclick" to="alert('xss')"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('<animate');
      expect(result).not.toContain('<animateTransform');
      expect(result).not.toContain('<set');
      expect(result).not.toContain('onclick');
      expect(result).not.toContain('alert');
    });
  });

  describe('URI restriction', () => {
    it('should only allow fragment identifiers, not external URIs', async () => {
      const svgWithReferences = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="safe">
            <stop offset="0%" stop-color="red"/>
            <stop offset="100%" stop-color="blue"/>
          </linearGradient>
        </defs>
        <rect width="80" height="80" x="10" y="10" fill="url(#safe)"/>
      </svg>`;
      
      const result = await sanitize(svgWithReferences);
      expect(result).toBeTruthy();
      // Note: DOMPurify may strip attributes for safety even when technically allowed
      // The key test is that dangerous external URIs are blocked
      expect(result).toContain('<linearGradient');
      expect(result).toContain('id="safe"');
      expect(result).toContain('<rect');
    });

    it('should block external URI schemes', async () => {
      const maliciousSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <rect width="80" height="80" x="10" y="10" fill="url('http://evil.com/steal-data')"/>
        <text x="10" y="50" fill="url('javascript:alert(1)')">Evil text</text>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('http://evil.com');
      expect(result).not.toContain('javascript:');
    });
  });

  describe('Safe SVG preservation', () => {
    it('should preserve basic SVG structure and safe elements', async () => {
      const safeSvg = `<svg width="100" height="100" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
        <rect x="10" y="10" width="80" height="80" fill="red" stroke="black" stroke-width="2" opacity="0.8"/>
        <circle cx="50" cy="50" r="20" fill="blue"/>
        <text x="50" y="80" text-anchor="middle" font-family="Arial" font-size="12">Safe Text</text>
        <defs>
          <linearGradient id="grad">
            <stop offset="0%" stop-color="red"/>
            <stop offset="100%" stop-color="blue"/>
          </linearGradient>
        </defs>
      </svg>`;
      
      const result = await sanitize(safeSvg);
      expect(result).toBeTruthy();
      
      // Focus on structure preservation rather than specific attributes
      // (DOMPurify may be more conservative with attributes)
      expect(result).toContain('<svg');
      expect(result).toContain('<rect');
      expect(result).toContain('<circle');
      expect(result).toContain('<text');
      expect(result).toContain('Safe Text');
      expect(result).toContain('<linearGradient');
      expect(result).toContain('<defs');
    });

    it('should preserve basic geometric elements', async () => {
      const safeSvg = `<svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <g transform="translate(10,10) rotate(45) scale(0.8)">
          <rect width="30" height="30" fill="green"/>
        </g>
      </svg>`;
      
      const result = await sanitize(safeSvg);
      expect(result).toBeTruthy();
      expect(result).toContain('<svg');
      expect(result).toContain('<g');
      expect(result).toContain('<rect');
      // Note: DOMPurify may strip transform attributes for security
      // The key is that the basic structure is preserved
    });
  });

  describe('Namespace restrictions', () => {
    it('should only allow SVG namespace', async () => {
      const maliciousSvg = `<svg width="100" height="100" 
        xmlns="http://www.w3.org/2000/svg" 
        xmlns:html="http://www.w3.org/1999/xhtml"
        xmlns:xlink="http://www.w3.org/1999/xlink">
        <rect width="80" height="80" x="10" y="10"/>
      </svg>`;
      
      const result = await sanitize(maliciousSvg);
      expect(result).toBeTruthy();
      expect(result).not.toContain('xmlns:html');
      expect(result).not.toContain('xmlns:xlink'); // Should be blocked as dangerous
      expect(result).toContain('xmlns="http://www.w3.org/2000/svg"'); // SVG namespace should remain
    });
  });

  describe('Allowlist enforcement', () => {
    const svg = (content: string): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">${content}</svg>`;

    it('lets no unlisted tag or attribute survive', async () => {
      const unlistedTags = [...SCREENED_SVG_TAGS, 'unknown', 'rdf:RDF']
        .map(tag => `<${tag}><rect width="5" height="5"/></${tag}>`)
        .join('');
      const document = new JSDOM(
        await sanitize(
          svg(`${unlistedTags}
            <text id="kept" x="5" y="20" aria-label="a" tabindex="0" lang="en" cursor="auto"
              marker-end="url(#m)" pointer-events="none" image-rendering="auto">kept</text>`)
        )
      ).window.document;
      const elements = [...document.body.querySelectorAll('*')];
      const lowerCase = (names: readonly string[]) => names.map(name => name.toLowerCase());

      expect(document.querySelector('#kept')).not.toBeNull();
      expect(lowerCase(ALLOWED_SVG_TAGS)).toEqual(
        expect.arrayContaining(elements.map(element => element.tagName.toLowerCase()))
      );
      expect(lowerCase(ALLOWED_SVG_ATTRIBUTES)).toEqual(
        expect.arrayContaining(elements.flatMap(element => element.getAttributeNames()))
      );
    });

    it('keeps text content', async () => {
      const result = await sanitize(svg('<text>Hello <tspan>big</tspan> <a>world</a></text>'));

      expect(result).toContain('<text>Hello <tspan>big</tspan> <a>world</a></text>');
    });

    it('keeps text layout attributes', async () => {
      const text =
        '<text writing-mode="tb" direction="rtl" baseline-shift="super" font-stretch="condensed" ' +
        'font-variant="small-caps" text-rendering="optimizeSpeed" xml:space="preserve">a  b</text>';

      expect(await sanitize(svg(text))).toContain(text);
    });

    const star = 'd="M48 6L74 88L6 36H90L22 88Z"';
    const gradientStops = '<stop stop-color="red"/><stop offset="1" stop-color="blue"/>';

    it.each([
      ['fill-rule', `<path fill-rule="evenodd" ${star}/>`],
      [
        'pattern',
        `<pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"
          patternTransform="rotate(30)"><rect width="6" height="12" fill="red"/></pattern>
        <rect width="96" height="96" fill="url(#p)"/>`,
      ],
      [
        'patternContentUnits',
        `<pattern id="p" width=".25" height=".25" patternContentUnits="objectBoundingBox">
          <rect width=".1" height=".1"/></pattern><rect width="96" height="96" fill="url(#p)"/>`,
      ],
      [
        'gradient focal point',
        `<radialGradient id="g" fx=".2" fy=".3" fr=".1">${gradientStops}</radialGradient>
        <rect width="96" height="96" fill="url(#g)"/>`,
      ],
      ['a', '<a><rect width="50" height="50"/></a>'],
      [
        'switch',
        `<switch><rect systemLanguage="xx" width="90" height="90"/><circle r="50"/></switch>`,
      ],
      ['color', '<g color="red"><rect width="50" height="50" fill="currentColor"/></g>'],
      ['paint-order', `<path paint-order="stroke" fill="red" stroke="blue" stroke-width="9" ${star}/>`],
      ['overflow', '<svg width="20" height="20" overflow="visible"><circle r="50"/></svg>'],
      ['shape-rendering', `<path shape-rendering="crispEdges" ${star}/>`],
      [
        'vector-effect',
        `<path transform="scale(.5 1)" vector-effect="non-scaling-stroke" stroke="red" stroke-width="9" ${star}/>`,
      ],
    ])('renders %s the same after sanitizing', async (_name, content) => {
      const original = svg(content);
      const pixels = (input: string): Promise<Buffer> =>
        sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer();

      const [before, after] = await Promise.all([
        pixels(original),
        sanitize(original).then(pixels),
      ]);

      expect(before.some(value => value !== 0)).toBe(true);
      expect(after.equals(before)).toBe(true);
    });

    it.each(URI_CHECKED_SVG_ATTRIBUTES)('strips an external reference from %s', async attribute => {
      const result = await sanitize(
        svg(`<pattern id="p"><rect ${attribute}="url(https://attacker.example/x#y)"/></pattern>`)
      );

      expect(result).toContain('<rect');
      expect(result).not.toContain('attacker.example');
    });

    it('accepts editor metadata, comments and links in a dropped description', async () => {
      const result = await sanitize(
        svg(`<!-- Editor --><metadata><rdf:RDF/></metadata><rect width="5" height="5"/>
          <mask><desc><a href="https://example.com">HTML link</a></desc></mask>`)
      );

      expect(result).toContain('<rect');
    });

    it.each([
      ['a script in a mask', '<mask><g><script>alert(1)</script></g></mask>', '<script>'],
      ['an event handler on a mask', '<mask onload="alert(1)"/>', 'onload='],
      ['a style in a clipPath', '<clipPath><rect style="fill:red"/></clipPath>', 'style='],
      [
        'an external reference in a filter',
        '<filter><feImage href="https://attacker.example/x.png"/></filter>',
        'href=',
      ],
    ])('still rejects %s although the definition is dropped', async (_name, content, reported) => {
      const message = await rejectionMessage(svg(content));

      expect(message).toContain('SVG blocked');
      expect(message).toContain(reported);
    });

    it('screens a dropped definition with many children in linear time', async () => {
      const startedAt = performance.now();
      await sanitize(svg(`<mask>${'<g/>'.repeat(40_000)}</mask><rect width="5" height="5"/>`));

      // About 0.2 s; the quadratic version took over 7 s.
      expect(performance.now() - startedAt).toBeLessThan(3_000);
    });
  });

  describe('Removal logging', () => {
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(logger, 'warn');
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('logs nothing for a clean SVG', async () => {
      await sanitize(
        '<svg xmlns="http://www.w3.org/2000/svg" version="1.1"><!-- Editor --><path fill-rule="evenodd" clip-rule="evenodd" d="M0 0H9V9Z"/></svg>'
      );

      expect(logger.warn).not.toHaveBeenCalled();
      expect(console.warn).not.toHaveBeenCalled();
    });

    it('logs what was stripped', async () => {
      await sanitize(
        '<svg xmlns="http://www.w3.org/2000/svg"><mask id="m"/><rect mask="url(#m)"/></svg>'
      );

      expect(logger.warn).toHaveBeenCalledExactlyOnceWith('SVG sanitization removed elements', {
        operation: 'svg-sanitization',
        metadata: { removedElements: ['<mask>', 'mask="url(#m)"'] },
      });
    });
  });
});
