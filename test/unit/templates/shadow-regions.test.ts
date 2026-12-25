import sharp from 'sharp';
import { createFallbackImage } from '../../../src/core/image-generator';
import { renderOverlaySvg } from '../../../src/core/overlay-generator';
import { generateClassicOverlay } from '../../../src/templates/classic';
import { generateModernOverlay } from '../../../src/templates/modern';
import type { PreviewOptions } from '../../../src/types';

vi.mock('../../../src/core/overlay-generator', { spy: true });

const url = 'https://example.com/article';
const longTitle = 'Quick gypsy jumping foxes over (lazy) brown dogs, again and again today';
const titles = {
  'one line': 'Édgy jÇ',
  'two lines': longTitle,
  Korean: '한국어 제목은 이렇게 길어서 두 줄로 넘어가야 하니 조금 더 길게 씁니다',
  Arabic: 'مرحبا بكم في هذا المقال الطويل عن الخط العربي والتشكيل بِسْمِ ٱللَّٰهِ ﷽',
  Thai: 'ที่นี่มีน้ำตกปู่ย่าผู้ยิ่งใหญ่ที่สุดในโลกและเรื่องเล่าที่ยาวมากกว่านี้',
  emoji: '🎉👩‍👩‍👧‍👦 Launch 🚀 party 🏳️‍🌈 for everyone 🥳 with more emoji 🎂🎈',
};
const customColors = {
  text: '#7f1d1d',
  accent: '#ff8800',
  background: '#123456',
  overlay: 'rgba(10,200,30,0.35)',
};

async function overlaySvg(
  kind: 'modern' | 'fallback' | 'classic',
  title: string,
  width: number,
  height: number,
  colors?: PreviewOptions['colors']
): Promise<string> {
  if (kind === 'fallback') {
    await createFallbackImage(url, { width, height, colors, fallback: { text: title } });
    return vi.mocked(renderOverlaySvg).mock.lastCall![0];
  }
  const generate = kind === 'modern' ? generateModernOverlay : generateClassicOverlay;
  const metadata = { title, description: `${title} ${longTitle}`, url, domain: 'example.com' };
  return generate(metadata, width, height, { colors });
}

function renderPixels(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: 72 }).ensureAlpha().raw().toBuffer();
}

/** The same overlay with every filter region reaching a full canvas past each edge. */
function widenFilterRegions(svg: string, width: number, height: number) {
  let regions = 0;
  const widened = svg.replace(
    /(<filter id="\w+" filterUnits="userSpaceOnUse") x="\S+" y="\S+" width="\S+" height="\S+"/g,
    (_match, start: string) => {
      regions++;
      return `${start} x="${-width}" y="${-height}" width="${width * 3}" height="${height * 3}"`;
    }
  );
  return { widened, regions };
}

describe('bounded filter regions', () => {
  describe.each([
    { kind: 'modern', regions: 3 },
    { kind: 'fallback', regions: 2 },
    { kind: 'classic', regions: 1 },
  ] as const)('$kind overlay', ({ kind, regions }) => {
    it.each([
      { width: 1200, height: 630, colors: undefined },
      { width: 320, height: 168, colors: customColors },
      { width: 420, height: 800, colors: customColors },
    ])('does not clip text or shadows at $width x $height', async ({ width, height, colors }) => {
      for (const [name, title] of Object.entries(titles)) {
        const svg = await overlaySvg(kind, title, width, height, colors);
        const full = widenFilterRegions(svg, width, height);

        // Every filter is bounded; a CSS filter function would cover the whole canvas.
        expect(full.regions).toBe(regions);
        expect(svg.match(/<filter\b/g)).toHaveLength(regions);
        expect(svg).not.toContain('drop-shadow(');

        const [bounded, unbounded] = await Promise.all([
          renderPixels(svg),
          renderPixels(full.widened),
        ]);
        expect(bounded.equals(unbounded), name).toBe(true);
      }
    });
  });

  it.each([
    {
      kind: 'modern',
      titleShadow: '0 4px 6px rgba(0,0,0,0.4)',
      descriptionShadow: '0 2px 4px rgba(0,0,0,0.3)',
    },
    {
      kind: 'fallback',
      titleShadow: '0 2px 4px rgba(0,0,0,0.3)',
      descriptionShadow: '0 1px 2px rgba(0,0,0,0.3)',
    },
  ] as const)('draws the $kind shadows like the CSS filters they replace', async ({ kind, ...shadows }) => {
    const svg = await overlaySvg(kind, longTitle, 1200, 630);
    const pixels = await renderPixels(svg);
    expect(svg.match(/class="title"/g)).toHaveLength(2);

    for (const [id, cssShadow] of Object.entries(shadows)) {
      const reference = `filter: url(#${id});`;
      const [withCssShadow, withoutShadow] = await Promise.all([
        renderPixels(svg.replace(reference, `filter: drop-shadow(${cssShadow});`)),
        renderPixels(svg.replace(reference, '')),
      ]);
      expect(pixels.equals(withCssShadow), id).toBe(true);
      expect(pixels.equals(withoutShadow), id).toBe(false);
    }
  });
});
