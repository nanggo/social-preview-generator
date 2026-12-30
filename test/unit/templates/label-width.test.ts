import { describe, expect, it } from 'vitest';
import { generateClassicOverlay } from '../../../src/templates/classic';
import { generateMinimalOverlay } from '../../../src/templates/minimal';
import { generateModernOverlay } from '../../../src/templates/modern';

const metadata = { title: 'Title', url: 'https://example.com/' };

const textContents = (svg: string): string[] =>
  Array.from(svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g), ([, content]) => content.trim());

describe.each([
  ['modern', generateModernOverlay, (name: string) => [name.toUpperCase()]],
  ['classic', generateClassicOverlay, (name: string) => [name, name]],
  ['minimal', generateMinimalOverlay, (name: string) => [name.toUpperCase()]],
])('%s template labels', (_, generateOverlay, siteNameTexts) => {
  it.each(['Wm', '가나', '漢字', '😀', 'word '])(
    'shortens a site name and domain that leave the canvas (%s)',
    (unit) => {
      const long = unit.repeat(2_000);
      const svg = generateOverlay({ ...metadata, siteName: long, domain: long }, 1200, 630);
      const shortened = textContents(svg).filter((label) => label !== 'Title');

      expect(shortened).toHaveLength(siteNameTexts('').length + 1);
      for (const label of shortened) {
        expect(label).toMatch(/^.{10,150}\.\.\.$/u);
      }
    }
  );

  it.each([1200, 320])('keeps ordinary labels whole on a canvas %i wide', (width) => {
    const siteName = 'Example Blog';
    const svg = generateOverlay({ ...metadata, siteName, domain: 'blog.example.com' }, width, 630);

    expect(textContents(svg)).toEqual(
      expect.arrayContaining([...siteNameTexts(siteName), 'blog.example.com'])
    );
  });

  it('omits missing labels', () => {
    const labels = textContents(generateOverlay({ ...metadata, image: 'x' }, 1200, 630));
    expect(labels).toEqual(['Title']);
  });
});
