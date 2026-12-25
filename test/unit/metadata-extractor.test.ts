import { vi } from 'vitest';
import { extractMetadata, validateMetadata, applyFallbacks, fetchImage } from '../../src/core/metadata-extractor';
import { ErrorType, ExtractedMetadata, PreviewGeneratorError } from '../../src/types';
import { mockHtmlWithOg, mockHtmlMinimal, mockHtmlWithTwitter } from '../fixtures/mock-html';
import axios from 'axios';
import ogs from 'open-graph-scraper';
import * as imageSecurity from '../../src/utils/image-security';
import { validateRequestSecurity } from '../../src/utils/enhanced-secure-agent';

vi.mock('axios');
vi.mock('open-graph-scraper');
vi.mock('../../src/utils/image-security');
vi.mock('../../src/utils/enhanced-secure-agent', () => ({
  getEnhancedSecureHttpAgent: vi.fn(() => ({ kind: 'http' })),
  getEnhancedSecureHttpsAgent: vi.fn(() => ({ kind: 'https' })),
  validateRequestSecurity: vi.fn().mockResolvedValue({
    allowed: true,
    blockedIPs: [],
    allowedIPs: [],
  }),
}));

const mockedAxios = axios as vi.Mocked<typeof axios>;
const mockedOgs = ogs as vi.MockedFunction<typeof ogs>;
const mockedImageSecurity = imageSecurity as vi.Mocked<typeof imageSecurity>;
const mockedValidateRequestSecurity = vi.mocked(validateRequestSecurity);

describe('Metadata Extractor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Mock validateImageBuffer to return the validated bytes unchanged for these tests
    mockedImageSecurity.validateImageBuffer = vi.fn().mockImplementation(async imageBuffer => imageBuffer);
  });

  describe('extractMetadata', () => {
    it('should extract Open Graph metadata successfully', async () => {
      const testUrl = 'https://example.com';
      
      mockedAxios.get.mockResolvedValueOnce({
        data: mockHtmlWithOg,
      });

      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          ogTitle: 'Test OG Title',
          ogDescription: 'Test OG Description',
          ogImage: [{ url: 'https://example.com/image.jpg' }],
          ogSiteName: 'Test Site',
          favicon: '/favicon.ico',
        },
        html: mockHtmlWithOg,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(result).toEqual({
        title: 'Test OG Title',
        description: 'Test OG Description',
        image: 'https://example.com/image.jpg',
        siteName: 'Test Site',
        favicon: 'https://example.com/favicon.ico',
        url: 'https://example.com/',
        domain: 'example.com',
        locale: 'en_US',
        author: undefined,
        publishedDate: undefined,
      });
      expect(mockedValidateRequestSecurity).toHaveBeenCalledWith(
        new URL(testUrl).toString(),
        expect.any(AbortSignal)
      );
    });

    it('should classify operational DNS validation failures as fetch errors', async () => {
      const internalReason = 'Security validation error: getaddrinfo ENOTFOUND 10.0.0.9';
      mockedValidateRequestSecurity.mockResolvedValueOnce({
        allowed: false,
        blockedIPs: [],
        allowedIPs: [],
        reason: internalReason,
        failureKind: 'operational',
      } as Awaited<ReturnType<typeof validateRequestSecurity>>);

      const error = await extractMetadata('https://dns-failure.example/path').catch(
        value => value as PreviewGeneratorError
      );

      expect(error).toMatchObject({
        type: ErrorType.FETCH_ERROR,
        message: 'Failed to fetch data',
      });
      expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain(
        internalReason
      );
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('does not expose blocked DNS addresses through public errors', async () => {
      mockedValidateRequestSecurity.mockResolvedValueOnce({
        allowed: false,
        blockedIPs: ['10.23.45.67'],
        allowedIPs: ['203.0.113.8'],
        reason: 'Blocked private or reserved IPs: 10.23.45.67',
        failureKind: 'policy',
      } as Awaited<ReturnType<typeof validateRequestSecurity>>);

      const error = await extractMetadata('https://internal-alias.example/path').catch(
        value => value as PreviewGeneratorError
      );
      const serialized = JSON.stringify({ message: error.message, details: error.details });

      expect(error).toMatchObject({
        type: ErrorType.VALIDATION_ERROR,
        message: 'URL blocked by security policy',
      });
      expect(serialized).not.toContain('10.23.45.67');
      expect(serialized).not.toContain('203.0.113.8');
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('should restore socket policy violations wrapped by the HTTP client', async () => {
      const policyError = new PreviewGeneratorError(
        ErrorType.VALIDATION_ERROR,
        'Connection blocked: private redirect target'
      );
      const transportError = Object.assign(new Error('Redirect request failed'), {
        cause: policyError,
      });
      mockedAxios.get.mockRejectedValueOnce(
        Object.assign(new Error('Axios request failed'), { cause: transportError })
      );

      await expect(extractMetadata('https://redirect-origin.example/path')).rejects.toBe(
        policyError
      );
    });

    it('does not expose URL secrets through returned network errors or nested details', async () => {
      const secret = 'never-expose-this-token';
      mockedAxios.get.mockRejectedValueOnce(
        Object.assign(new Error(`request failed for token=${secret}`), {
          code: 'ECONNRESET',
          config: { url: `https://example.com/private?token=${secret}` },
        })
      );

      const error = await extractMetadata(
        `https://example.com/private?token=${secret}`
      ).catch(value => value as PreviewGeneratorError);
      const serialized = JSON.stringify({
        message: error.message,
        stack: error.stack,
        details: error.details,
      });

      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain('/private');
      expect(error.details).toMatchObject({ name: 'Error', code: 'ECONNRESET' });
    });

    it('should handle Twitter Card metadata', async () => {
      const testUrl = 'https://twitter-example.com';
      
      mockedAxios.get.mockResolvedValueOnce({
        data: mockHtmlWithTwitter,
      });

      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          twitterTitle: 'Twitter Title',
          twitterDescription: 'Twitter Description',
          twitterImage: [{ url: 'https://example.com/twitter-image.jpg' }],
          twitterSite: '@testsite',
        },
        html: mockHtmlWithTwitter,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(result.title).toBe('Twitter Title');
      expect(result.description).toBe('Twitter Description');
      expect(result.image).toBe('https://example.com/twitter-image.jpg');
    });

    it('should handle minimal metadata', async () => {
      const testUrl = 'https://minimal.com';
      
      mockedAxios.get.mockResolvedValueOnce({
        data: mockHtmlMinimal,
      });

      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          dcTitle: 'Minimal Page',
        },
        html: mockHtmlMinimal,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(result.title).toBe('Minimal Page');
      expect(result.domain).toBe('minimal.com');
      expect(result.favicon).toBe('https://minimal.com/favicon.ico');
    });

    it('should resolve metadata against the last validated redirect URL', async () => {
      const testUrl = 'https://origin.example/start';

      mockedAxios.get.mockImplementationOnce(async (_url, config) => {
        config?.beforeRedirect?.(
          {
            protocol: 'https:',
            hostname: 'intermediate.example',
            path: '/step',
            href: 'https://intermediate.example/step',
          },
          { headers: {}, statusCode: 302 }
        );
        config?.beforeRedirect?.(
          {
            protocol: 'https:',
            hostname: 'www.redirected.example',
            port: '8443',
            path: '/articles/2026/story.html?ref=home',
            href: 'https://www.redirected.example:8443/articles/2026/story.html?ref=home',
          },
          { headers: {}, statusCode: 302 }
        );
        return { data: mockHtmlMinimal };
      });
      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          ogTitle: 'Redirected article',
          ogImage: [{ url: '../assets/card.jpg' }],
          favicon: './favicon.svg',
        },
        html: mockHtmlMinimal,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(result).toMatchObject({
        title: 'Redirected article',
        image: 'https://www.redirected.example:8443/articles/assets/card.jpg',
        siteName: 'redirected.example',
        favicon: 'https://www.redirected.example:8443/articles/2026/favicon.svg',
        url: 'https://www.redirected.example:8443/articles/2026/story.html?ref=home',
        domain: 'www.redirected.example',
      });
    });

    it.each(['http:', 'https:'])('blocks %s private literal redirects before the next request', async protocol => {
      mockedAxios.get.mockImplementationOnce(async (_url, config) => {
        config?.beforeRedirect?.(
          {
            protocol,
            hostname: '127.0.0.1',
            path: '/',
            href: `${protocol}//127.0.0.1/`,
          },
          { headers: { location: `${protocol}//127.0.0.1/` }, statusCode: 302 }
        );
        throw new Error('unreachable');
      });

      const origin = `https://${protocol === 'http:' ? 'http' : 'https'}-private-redirect-origin.example/start`;
      await expect(extractMetadata(origin)).rejects.toMatchObject({
        type: ErrorType.VALIDATION_ERROR,
      });
      expect(mockedOgs).not.toHaveBeenCalled();
    });

    it('should ignore non-string OG text and use the next valid value', async () => {
      const testUrl = 'https://typed-metadata.example/page';

      mockedAxios.get.mockResolvedValueOnce({ data: mockHtmlMinimal });
      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          ogTitle: { value: 'unsafe title shape' },
          twitterTitle: ['  Safe title  '],
          ogDescription: 42,
          twitterDescription: ['Safe\n description'],
          ogSiteName: {},
          applicationName: ['Safe Site'],
          favicon: { href: '/favicon.ico' },
          author: {},
          dcCreator: ['Safe Author'],
          ogArticlePublishedTime: 42,
          articlePublishedTime: ['2026-07-14'],
          ogLocale: {},
          inLanguage: ['ko_KR'],
        } as any,
        html: mockHtmlMinimal,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(result).toMatchObject({
        title: 'Safe title',
        description: 'Safe description',
        siteName: 'Safe Site',
        favicon: 'https://typed-metadata.example/favicon.ico',
        author: 'Safe Author',
        publishedDate: '2026-07-14',
        locale: 'ko_KR',
      });
    });

    it('should use a valid Twitter image when the OG image URL is unsupported', async () => {
      const testUrl = 'https://image-fallback.example/page';

      mockedAxios.get.mockResolvedValueOnce({ data: mockHtmlMinimal });
      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          ogTitle: 'Image fallback',
          ogImage: [{ url: 'data:image/png;base64,unsafe' }],
          twitterImage: [{ url: '//cdn.example/twitter-card.jpg' }],
        },
        html: mockHtmlMinimal,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(result.image).toBe('https://cdn.example/twitter-card.jpg');
    });

    it('should truncate cleaned remote metadata text to 10,000 characters', async () => {
      const testUrl = 'https://long-metadata.example';

      mockedAxios.get.mockResolvedValueOnce({ data: mockHtmlMinimal });
      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: {
          ogTitle: `  ${'a'.repeat(9_999)}😀z  `,
          ogDescription: 'b'.repeat(10_001),
          ogArticlePublishedTime: 'c'.repeat(10_001),
          ogLocale: 'd'.repeat(10_001),
        },
        html: mockHtmlMinimal,
        response: {} as any,
      });

      const result = await extractMetadata(testUrl);

      expect(Array.from(result.title)).toHaveLength(10_000);
      expect(result.description).toHaveLength(10_000);
      expect(result.title).toBe(`${'a'.repeat(9_999)}😀`);
      expect(result.description).toBe('b'.repeat(10_000));
      expect(result.publishedDate).toBe('c'.repeat(10_000));
      expect(result.locale).toBe('d'.repeat(10_000));
    });

    it('should give the scraper only the parts of the page that it reads', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: '<title>Title</title><table><div><img src="/a.png">text',
      });
      mockedOgs.mockResolvedValue({
        error: false,
        result: { ogTitle: 'Title', twitterTitle: 'Other title' },
        html: '',
        response: {} as any,
      });

      await extractMetadata('https://reduced.example/');

      const html = '<html><head><title>Title</title></head><body><img src="/a.png"></body></html>';
      expect(mockedOgs.mock.calls).toEqual([[{ html }], [{ html, onlyGetOpenGraphInfo: true }]]);
      mockedOgs.mockReset();
    });

    it('should report pages that are too complex without scraping them', async () => {
      const html = Array.from({ length: 20_000 }, (_, index) => `<b a${index}>`).join('');
      mockedAxios.get.mockResolvedValueOnce({ data: html });

      await expect(extractMetadata('https://complex.example/')).rejects.toMatchObject({
        type: ErrorType.FETCH_ERROR,
        message: 'HTML structure is too complex',
      });
      expect(mockedOgs).not.toHaveBeenCalled();
    });

    it('should throw error for invalid URL', async () => {
      const invalidUrl = 'not-a-url';

      await expect(extractMetadata(invalidUrl)).rejects.toThrow();
    });

    it('should fail immediately on network error (no fallback re-fetch)', async () => {
      const testUrl = 'https://error-example.com';

      // Axios call fails — network-level errors are not retried
      mockedAxios.get.mockRejectedValueOnce(new Error('Network error'));

      await expect(extractMetadata(testUrl)).rejects.toThrow('Failed to fetch data');
    });

    it('aborts a pending HTML response at the configured total deadline', async () => {
      vi.useFakeTimers();
      const testUrl = 'https://slow-html.example';
      let requestSignal: AbortSignal | undefined;

      mockedAxios.get.mockImplementationOnce((_url, config) => {
        requestSignal = config?.signal;
        return new Promise((_, reject) => {
          requestSignal?.addEventListener(
            'abort',
            () => reject(requestSignal?.reason ?? new Error('aborted')),
            { once: true }
          );
        });
      });

      const request = extractMetadata(testUrl, { timeout: 50 });
      const rejected = expect(request).rejects.toMatchObject({
        type: ErrorType.FETCH_ERROR,
        message: expect.stringContaining('Network request deadline exceeded after 50ms'),
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(requestSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(50);

      await rejected;
      expect(requestSignal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });

    it('disables implicit environment proxies and configures protocol-specific secure agents', async () => {
      const testUrl = 'https://proxy-boundary.example/page';

      mockedAxios.get.mockResolvedValueOnce({ data: mockHtmlMinimal });
      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: { dcTitle: 'Proxy boundary' },
        html: mockHtmlMinimal,
        response: {} as any,
      });

      await extractMetadata(testUrl);

      expect(mockedAxios.get).toHaveBeenCalledWith(
        `${testUrl}`,
        expect.objectContaining({
          responseType: 'arraybuffer',
          timeout: 8000,
          maxRedirects: 3,
          maxContentLength: 1024 * 1024,
          maxBodyLength: 1024 * 1024,
          proxy: false,
          httpAgent: { kind: 'http' },
          httpsAgent: { kind: 'https' },
        })
      );
    });

    it('blocks HTTPS-only requests from redirecting to HTTP', async () => {
      const testUrl = 'https://redirect-boundary.example/page';

      mockedAxios.get.mockResolvedValueOnce({ data: mockHtmlMinimal });
      mockedOgs.mockResolvedValueOnce({
        error: false,
        result: { dcTitle: 'Redirect boundary' },
        html: mockHtmlMinimal,
        response: {} as any,
      });

      await extractMetadata(testUrl, { httpsOnly: true });

      const requestConfig = mockedAxios.get.mock.calls[0][1];
      const beforeRedirect = requestConfig?.beforeRedirect;

      expect(beforeRedirect).toBeTypeOf('function');
      expect(() =>
        beforeRedirect?.(
          {
            protocol: 'https:',
            hostname: 'proxy.example',
            path: 'http://redirect.example/',
            href: 'http://redirect.example/',
          },
          { headers: {}, statusCode: 302 }
        )
      ).toThrow('HTTPS-only mode');
      expect(() =>
        beforeRedirect?.(
          {
            protocol: 'https:',
            hostname: 'proxy.example',
            path: 'https://redirect.example/',
            href: 'https://redirect.example/',
          },
          { headers: {}, statusCode: 302 }
        )
      ).not.toThrow();
      expect(() =>
        beforeRedirect?.(
          { protocol: 'https:', hostname: 'redirect.example', path: '/' },
          { headers: {}, statusCode: 302 }
        )
      ).toThrow('canonical redirect URL is missing');
    });
  });

  describe('validateMetadata', () => {
    it('should return true for valid metadata', () => {
      const validMetadata: ExtractedMetadata = {
        title: 'Valid Title',
        url: 'https://example.com',
        domain: 'example.com',
      };

      expect(validateMetadata(validMetadata)).toBe(true);
    });

    it('should return false for metadata without title', () => {
      const invalidMetadata: ExtractedMetadata = {
        title: '',
        url: 'https://example.com',
        domain: 'example.com',
      };

      expect(validateMetadata(invalidMetadata)).toBe(false);
    });
  });

  describe('applyFallbacks', () => {
    it('should apply fallbacks for missing metadata', () => {
      const incompleteMetadata = {
        description: 'Some description',
      };
      const url = 'https://test.com/page';

      const result = applyFallbacks(incompleteMetadata, url);

      expect(result.title).toBe('test.com');
      expect(result.siteName).toBe('test.com');
      expect(result.favicon).toBe('https://test.com/favicon.ico');
      expect(result.url).toBe(url);
      expect(result.domain).toBe('test.com');
      expect(result.locale).toBe('en_US');
    });

    it('should preserve ports and internal www labels without leaking credentials', () => {
      const url = 'https://user:token@blog.www.example.com:8443/page';

      const result = applyFallbacks({}, url);

      expect(result.siteName).toBe('blog.www.example.com');
      expect(result.favicon).toBe('https://blog.www.example.com:8443/favicon.ico');
    });
  });

  describe('fetchImage', () => {
    it('aborts a pending image request when the total request deadline expires', async () => {
      vi.useFakeTimers();
      const imageUrl = 'https://example.com/slow-image.jpg';
      let requestSignal: AbortSignal | undefined;

      mockedAxios.get.mockImplementationOnce((_url, config) => {
        requestSignal = config?.signal;
        return new Promise((_, reject) => {
          requestSignal?.addEventListener(
            'abort',
            () => reject(requestSignal?.reason ?? new Error('aborted')),
            { once: true }
          );
        });
      });

      const request = fetchImage(imageUrl, { timeout: 50 });
      const rejected = expect(request).rejects.toMatchObject({
        type: ErrorType.IMAGE_ERROR,
        message: expect.stringContaining('Network request deadline exceeded after 50ms'),
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(mockedAxios.get).toHaveBeenCalledOnce();
      expect(requestSignal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(50);

      await rejected;
      expect(requestSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });

    it('composes caller abort with the image deadline and reports IMAGE_ERROR', async () => {
      vi.useFakeTimers();
      const imageUrl = 'https://example.com/caller-aborted.jpg';
      const caller = new AbortController();
      const callerReason = new Error('caller canceled image request');
      let requestSignal: AbortSignal | undefined;

      mockedAxios.get.mockImplementationOnce((_url, config) => {
        requestSignal = config?.signal;
        return new Promise((_, reject) => {
          requestSignal?.addEventListener(
            'abort',
            () => reject(requestSignal?.reason ?? new Error('aborted')),
            { once: true }
          );
        });
      });

      const request = fetchImage(imageUrl, { timeout: 1000 }, caller.signal);
      const rejected = expect(request).rejects.toMatchObject({
        type: ErrorType.IMAGE_ERROR,
        message: expect.stringContaining('Network request aborted'),
      });
      await vi.advanceTimersByTimeAsync(0);

      caller.abort(callerReason);

      await rejected;
      expect(requestSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });

    it('should fetch image successfully', async () => {
      const imageUrl = 'https://example.com/image.jpg';
      const abortController = new AbortController();
      // Mock JPEG image data with proper magic bytes
      const mockImageData = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array(100).fill(0)]);

      mockedAxios.get.mockResolvedValueOnce({
        data: mockImageData,
      });

      const result = await fetchImage(imageUrl, undefined, abortController.signal);

      const securitySignal = mockedValidateRequestSecurity.mock.calls.at(-1)?.[1];

      expect(result).toEqual(mockImageData);
      expect(mockedAxios.get).toHaveBeenCalledWith(imageUrl, expect.objectContaining({
        responseType: 'arraybuffer',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SocialPreviewBot/1.0)',
        },
        timeout: 12000,
        maxRedirects: 3,
        maxContentLength: 15 * 1024 * 1024,
        maxBodyLength: 15 * 1024 * 1024,
        proxy: false,
        signal: securitySignal,
        httpAgent: { kind: 'http' },
        httpsAgent: { kind: 'https' },
      }));
      expect(mockedValidateRequestSecurity).toHaveBeenCalledWith(
        imageUrl,
        securitySignal
      );
      expect(securitySignal).toBeInstanceOf(AbortSignal);
      expect(securitySignal).not.toBe(abortController.signal);
    });

    it('should throw error on fetch failure', async () => {
      const imageUrl = 'https://example.com/invalid-image.jpg';

      mockedAxios.get.mockRejectedValueOnce(new Error('Image not found'));

      await expect(fetchImage(imageUrl)).rejects.toThrow();
    });
  });
});
