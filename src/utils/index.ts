/**
 * Common utility functions shared across the project
 */

import {
  CJK_LINE_BREAK,
  HANGUL,
  PROHIBITED_LINE_END,
  PROHIBITED_LINE_START,
  estimateGraphemeWidth,
  graphemeSegmenter,
} from './text-width';

// Re-export logger utilities
export * from './logger';

// Re-export validation utilities
export * from './validation';

/**
 * Escape XML special characters for safe SVG text rendering
 */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Adjust color brightness by a percentage
 * @param color - Color string (hex, rgb, rgba, hsl, hsla, or named color)
 * @param percent - Brightness adjustment percentage (-100 to 100)
 * @returns Adjusted color string (always returns hex format for consistency)
 */
export function adjustBrightness(color: string, percent: number): string {
  // Convert various color formats to RGB values
  const rgb = parseColor(color);
  if (!rgb) {
    // If parsing fails, return original color
    return color;
  }

  // Apply brightness adjustment
  const amt = Math.round(2.55 * percent);
  const r = Math.max(0, Math.min(255, rgb.r + amt));
  const g = Math.max(0, Math.min(255, rgb.g + amt));
  const b = Math.max(0, Math.min(255, rgb.b + amt));

  // Return as hex format
  return rgbToHex(r, g, b);
}

/**
 * Parse various color formats to RGB values
 * @param color - Color string in various formats
 * @returns RGB object or null if parsing fails
 */
function parseColor(color: string): { r: number; g: number; b: number } | null {
  const trimmedColor = color.trim().toLowerCase();

  // Hex colors (#RGB, #RRGGBB, #RRGGBBAA)
  if (trimmedColor.startsWith('#')) {
    const hex = trimmedColor.slice(1);
    if (hex.length === 3) {
      // #RGB -> #RRGGBB
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return { r, g, b };
    } else if (hex.length === 6) {
      // #RRGGBB
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return { r, g, b };
    } else if (hex.length === 8) {
      // #RRGGBBAA (ignore alpha)
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return { r, g, b };
    }
  }

  // RGB/RGBA colors
  const rgbMatch = trimmedColor.match(
    /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+)?\s*\)/
  );
  if (rgbMatch) {
    return {
      r: parseInt(rgbMatch[1], 10),
      g: parseInt(rgbMatch[2], 10),
      b: parseInt(rgbMatch[3], 10),
    };
  }

  // HSL/HSLA colors - basic conversion
  const hslMatch = trimmedColor.match(
    /hsla?\(\s*(\d+)\s*,\s*(\d+)%\s*,\s*(\d+)%\s*(?:,\s*[\d.]+)?\s*\)/
  );
  if (hslMatch) {
    const h = parseInt(hslMatch[1], 10) / 360;
    const s = parseInt(hslMatch[2], 10) / 100;
    const l = parseInt(hslMatch[3], 10) / 100;
    return hslToRgb(h, s, l);
  }

  // Named colors - basic support for common ones
  const namedColors: Record<string, { r: number; g: number; b: number }> = {
    black: { r: 0, g: 0, b: 0 },
    white: { r: 255, g: 255, b: 255 },
    red: { r: 255, g: 0, b: 0 },
    green: { r: 0, g: 128, b: 0 },
    blue: { r: 0, g: 0, b: 255 },
    yellow: { r: 255, g: 255, b: 0 },
    cyan: { r: 0, g: 255, b: 255 },
    magenta: { r: 255, g: 0, b: 255 },
    gray: { r: 128, g: 128, b: 128 },
    grey: { r: 128, g: 128, b: 128 },
    orange: { r: 255, g: 165, b: 0 },
    purple: { r: 128, g: 0, b: 128 },
  };

  if (namedColors[trimmedColor]) {
    return namedColors[trimmedColor];
  }

  return null;
}

/**
 * Convert RGB values to hex string
 */
function rgbToHex(r: number, g: number, b: number): string {
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}

/**
 * Convert HSL to RGB
 */
function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  let r, g, b;

  if (s === 0) {
    r = g = b = l; // achromatic
  } else {
    const hue2rgb = (p: number, q: number, t: number): number => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }

  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  };
}

/**
 * Wrap text to fit within specified constraints
 * @param text - Text to wrap
 * @param maxWidth - Maximum width in pixels
 * @param fontSize - Font size in pixels
 * @param maxLines - Maximum number of lines
 * @param fontFamily - Font family for width calculation (affects character width)
 * @returns Array of text lines
 */
export function wrapText(
  text: string,
  maxWidth: number,
  fontSize: number,
  maxLines: number,
  fontFamily: 'inter' | 'default' = 'default'
): string[] {
  const minGlyphWidth = fontSize * (fontFamily === 'inter' ? 0.55 : 0.6);
  const spaceWidth = estimateGraphemeWidth(' ', fontSize);
  const normalized = text.trim();
  if (!normalized || maxWidth < minGlyphWidth || maxLines < 1) {
    return [];
  }

  // Retain the template's usual width allowance and reserve extra room for wide glyphs.
  function glyphWidth(grapheme: string): number {
    if (grapheme === ' ') return spaceWidth;
    return Math.max(minGlyphWidth, estimateGraphemeWidth(grapheme, fontSize, minGlyphWidth));
  }

  function ellipsizeLine(line: string): string {
    const dotWidth = glyphWidth('.');
    const ellipsis = '.'.repeat(Math.min(3, Math.floor(maxWidth / dotWidth)));
    const availableWidth = maxWidth - ellipsis.length * dotWidth;
    let width = 0;
    let end = 0;
    for (const { segment } of graphemeSegmenter.segment(line)) {
      width += glyphWidth(segment);
      if (width > availableWidth) break;
      end += segment.length;
    }
    return line.slice(0, end).trimEnd() + ellipsis;
  }

  // Parts stay whole on a line: a word, or a piece of one that contains CJK text.
  function splitIntoParts(): Array<{ text: string; width: number; startsWord: boolean }> {
    const parts = [];
    for (const word of normalized.split(/\s+/u)) {
      let part = { text: '', width: 0, startsWord: true };
      let previous = '';
      for (const { segment } of graphemeSegmenter.segment(word)) {
        const width = glyphWidth(segment);
        if (previous && (CJK_LINE_BREAK.test(previous) || CJK_LINE_BREAK.test(segment))) {
          // Korean breaks at spaces, so Hanja or a bracket stays with the Hangul it touches.
          const isProhibited =
            PROHIBITED_LINE_END.test(previous) ||
            PROHIBITED_LINE_START.test(segment) ||
            HANGUL.test(previous) ||
            HANGUL.test(segment);
          // Without any allowed break in a full line, break anyway instead of losing text.
          const fillsLine = part.width <= maxWidth && part.width + width > maxWidth;
          if (!isProhibited || fillsLine) {
            parts.push(part);
            part = { text: '', width: 0, startsWord: false };
          }
        }
        part.text += segment;
        part.width += width;
        previous = segment;
      }
      parts.push(part);
    }
    return parts;
  }

  const parts = splitIntoParts();
  const lines: string[] = [];
  let nextPart = 0;
  while (nextPart < parts.length && lines.length < maxLines) {
    let { text: line, width: lineWidth } = parts[nextPart++];
    while (nextPart < parts.length) {
      const { text, width, startsWord } = parts[nextPart];
      const candidateWidth = lineWidth + (startsWord ? spaceWidth : 0) + width;
      if (candidateWidth > maxWidth) break;
      lineWidth = candidateWidth;
      line += startsWord ? ` ${text}` : text;
      nextPart++;
    }

    const hasHiddenParts = lines.length + 1 === maxLines && nextPart < parts.length;
    const needsEllipsis = lineWidth > maxWidth || hasHiddenParts;
    lines.push(needsEllipsis ? ellipsizeLine(line) : line);
  }

  return lines;
}

/**
 * Generate SVG gradient definition
 * @param id - Gradient ID for SVG reference
 * @param colors - Array of color stops
 * @param direction - Gradient direction (angle in degrees or keywords)
 * @returns SVG gradient definition string
 */
export function generateSvgGradient(
  id: string,
  colors: Array<{ offset: string; color: string; opacity?: number }>,
  direction: string | number = '0deg'
): string {
  // Convert direction to SVG coordinates
  let x1 = '0%',
    y1 = '0%',
    x2 = '100%',
    y2 = '0%';

  if (direction === 'vertical' || direction === '180deg') {
    x1 = '0%';
    y1 = '0%';
    x2 = '0%';
    y2 = '100%';
  } else if (typeof direction === 'number' || (typeof direction === 'string' && direction.endsWith('deg'))) {
    const angle = typeof direction === 'number' ? direction : parseInt(direction);
    const rad = (angle * Math.PI) / 180;
    x1 = '50%';
    y1 = '50%';
    x2 = `${50 + 50 * Math.cos(rad)}%`;
    y2 = `${50 + 50 * Math.sin(rad)}%`;
  }

  const stops = colors
    .map(
      ({ offset, color, opacity = 1 }) =>
        `<stop offset="${escapeXml(offset)}" style="stop-color:${escapeXml(color)};stop-opacity:${opacity}" />`
    )
    .join('\n    ');

  return `
    <linearGradient id="${escapeXml(id)}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
      ${stops}
    </linearGradient>
  `;
}

/**
 * Create SVG text element with proper positioning and styling
 * @param content - Text content
 * @param x - X coordinate
 * @param y - Y coordinate
 * @param className - CSS class name
 * @param attributes - Additional SVG attributes
 * @returns SVG text element string
 */
export function createSvgText(
  content: string,
  x: number | string,
  y: number | string,
  className?: string,
  attributes: Record<string, string | number> = {}
): string {
  const escapedContent = escapeXml(content);
  const classAttr = className ? `class="${escapeXml(className)}"` : '';
  const additionalAttrs = Object.entries(attributes)
    .map(([key, value]) => `${escapeXml(key)}="${escapeXml(String(value))}"`)
    .join(' ');

  return `<text x="${escapeXml(String(x))}" y="${escapeXml(String(y))}" ${classAttr} ${additionalAttrs}>${escapedContent}</text>`;
}

/**
 * Truncate text to specified length with ellipsis
 * @param text - Text to truncate
 * @param maxLength - Maximum length
 * @param ellipsis - Ellipsis string (default: '...')
 * @returns Truncated text
 */
export function truncateText(text: string, maxLength: number, ellipsis = '...'): string {
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength - ellipsis.length) + ellipsis;
}
