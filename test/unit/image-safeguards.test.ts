import { vi } from 'vitest';
import axios from 'axios';
import sharp from 'sharp';
import {
  MAX_IMAGE_HEIGHT,
  MAX_IMAGE_WIDTH,
  MAX_INPUT_PIXELS,
  MAX_SVG_SIZE,
} from '../../src/constants/security';
import { fetchImage } from '../../src/core/metadata-extractor';
import { ErrorType } from '../../src/types';
import { createSecureSharpInstance, validateImageBuffer } from '../../src/utils/image-security';

vi.mock('axios');
vi.mock('../../src/utils/enhanced-secure-agent', () => ({
  getEnhancedSecureHttpAgent: vi.fn(() => undefined),
  getEnhancedSecureHttpsAgent: vi.fn(() => undefined),
  validateRequestSecurity: vi.fn().mockResolvedValue({
    allowed: true,
    blockedIPs: [],
    allowedIPs: [],
  }),
}));

const mockedAxios = vi.mocked(axios);
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';

/** A one-colour PNG: tiny as a file, however many pixels it decodes to. */
function flatPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#123456' },
    limitInputPixels: false,
  })
    .png({ palette: true })
    .toBuffer();
}

describe('image safeguards', () => {
  beforeEach(() => {
    mockedAxios.get.mockReset();
  });

  it('keeps the documented pixel limits', () => {
    expect([MAX_IMAGE_WIDTH, MAX_IMAGE_HEIGHT, MAX_INPUT_PIXELS]).toEqual([
      8192,
      8192,
      64 * 1024 * 1024,
    ]);
  });

  it.each([
    ['too wide', MAX_IMAGE_WIDTH + 1, 1],
    ['too tall', 1, MAX_IMAGE_HEIGHT + 1],
  ])('rejects an image that is %s although it has few pixels', async (_name, width, height) => {
    await expect(validateImageBuffer(await flatPng(width, height))).rejects.toMatchObject({
      type: ErrorType.IMAGE_ERROR,
      message: expect.stringContaining('Image dimensions too large'),
    });
  });

  it('accepts an image at the width limit', async () => {
    const png = await flatPng(MAX_IMAGE_WIDTH, 1);
    await expect(validateImageBuffer(png)).resolves.toBe(png);
  });

  it('refuses to decode more pixels than the limit', async () => {
    const png = await flatPng(MAX_IMAGE_WIDTH + 1, MAX_IMAGE_HEIGHT);
    expect(png.length).toBeLessThan(1024 * 1024);

    await expect(createSecureSharpInstance(png).raw().toBuffer()).rejects.toThrow(/pixel limit/);
  });

  it('rejects an oversized SVG before sanitising it', async () => {
    const oversized = Buffer.from(svg.replace('<rect', `<!--${'x'.repeat(MAX_SVG_SIZE)}--><rect`));

    await expect(validateImageBuffer(oversized, true)).rejects.toMatchObject({
      type: ErrorType.IMAGE_ERROR,
      message: expect.stringContaining('SVG content too large'),
    });
  });

  it.each([
    ['declared as SVG', 'image/svg+xml'],
    ['declared as PNG', 'image/png'],
    ['without a content type', undefined],
  ])('rejects a downloaded SVG %s unless allowSvg is set', async (_name, contentType) => {
    const response = {
      data: Buffer.from(svg),
      headers: contentType ? { 'content-type': contentType } : {},
    };
    mockedAxios.get.mockResolvedValue(response);

    await expect(fetchImage('https://example.com/logo.svg')).rejects.toMatchObject({
      type: ErrorType.IMAGE_ERROR,
    });
    await expect(fetchImage('https://example.com/logo.svg', { allowSvg: false })).rejects.toMatchObject({
      type: ErrorType.IMAGE_ERROR,
    });
  });

  describe('image redirects', () => {
    type RedirectGuard = (
      options: { href: string },
      response: { headers: Record<string, string>; statusCode: number }
    ) => void;

    async function captureRedirectGuard(httpsOnly: boolean): Promise<RedirectGuard> {
      const png = await flatPng(2, 2);
      mockedAxios.get.mockResolvedValueOnce({ data: png, headers: { 'content-type': 'image/png' } });
      await fetchImage('https://example.com/cover.png', { httpsOnly });
      return mockedAxios.get.mock.calls[0][1]?.beforeRedirect as RedirectGuard;
    }

    const redirectTo = (guard: RedirectGuard, href: string) => () =>
      guard({ href }, { headers: { location: href }, statusCode: 302 });

    it.each(['http://127.0.0.1/a.png', 'http://169.254.169.254/latest', 'http://[::1]/a.png'])(
      'blocks a redirect to %s',
      async href => {
        const guard = await captureRedirectGuard(false);
        expect(redirectTo(guard, href)).toThrow(
          expect.objectContaining({ type: ErrorType.VALIDATION_ERROR })
        );
      }
    );

    it('blocks a downgrade to HTTP only in HTTPS-only mode', async () => {
      const strict = await captureRedirectGuard(true);
      expect(redirectTo(strict, 'http://example.com/a.png')).toThrow(/HTTPS-only/);

      mockedAxios.get.mockReset();
      const relaxed = await captureRedirectGuard(false);
      expect(redirectTo(relaxed, 'http://example.com/a.png')).not.toThrow();
    });
  });
});
