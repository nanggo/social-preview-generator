import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { vi } from 'vitest';
import { ErrorType } from '../../src/types';

const repositoryRoot = resolve(__dirname, '../..');

// Runs in its own Node process, where require.cache shows what the library has loaded so far.
const PROBE = `
const { join, sep } = require('node:path');
const library = require('./dist/index.js');
const { validateSvgContent } = require('./dist/utils/image-security.js');

const metadata = { title: 'Title', description: 'Description', url: 'https://example.com/' };
const loaded = () =>
  ['axios', 'dompurify', 'jsdom', 'open-graph-scraper', 'parse5'].filter(name =>
    Object.keys(require.cache).some(file => file.includes(join('node_modules', name) + sep))
  );

(async () => {
  const report = { imported: loaded() };

  for (const template of ['modern', 'classic', 'minimal', 'article']) {
    await library.generatePreviewFromMetadata(metadata, { template });
  }
  const custom = { name: 'custom', layout: { padding: 40 }, typography: { title: { fontSize: 40 } } };
  await library.generateImageWithTemplate({ ...metadata, domain: 'example.com' }, custom, {});
  report.rendered = loaded();

  await validateSvgContent(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  report.sanitizedSvg = loaded();

  await library.generatePreview('http://127.0.0.1/').catch(() => undefined);
  report.requestedUrl = loaded();

  // Answers in place of the network, but only if the library uses this same instance.
  require('axios').defaults.adapter = async config => ({
    data: Buffer.from('<title>Stubbed page</title>'),
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/html' },
    config,
  });
  const preview = await library.generatePreviewWithDetails('http://93.184.216.34/');
  report.extractedTitle = preview.metadata.title;
  report.extractedUrl = loaded();

  process.stdout.write(JSON.stringify(report));
})();
`;

function compileLibrary(outDir: string): void {
  const configPath = join(repositoryRoot, 'tsconfig.json');
  const { options, fileNames } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config,
    ts.sys,
    repositoryRoot
  );
  ts.createProgram(fileNames, { ...options, outDir, declaration: false, noCheck: true }).emit();
}

// Malformed SVGs that reach libxml2 in parallel can abort a process that has not rendered yet.
const MALFORMED_OVERLAYS_PROBE = `
const library = require('./dist/index.js');

const template = {
  name: 'malformed',
  layout: { padding: 40 },
  typography: { title: { fontSize: 40 } },
  overlayGenerator: () =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><text>unclosed</svg>',
};

(async () => {
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () =>
      library.generateImageWithTemplate({ title: 'Title', url: 'https://example.com' }, template, {})
    )
  );
  const setupError = await library.setupFonts(['missing.ttf']).catch(error => error.message);

  process.stdout.write(
    JSON.stringify({ errors: results.map(result => result.reason?.type), setupError })
  );
})();
`;

describe('lazy module loading', () => {
  describe('in a new process', () => {
    let directory: string;

    const run = (probe: string): unknown => {
      const file = join(directory, 'probe.cjs');
      writeFileSync(file, probe);
      return JSON.parse(
        execFileSync(process.execPath, [file], {
          encoding: 'utf8',
          env: { ...process.env, NODE_ENV: 'production' },
        })
      );
    };

    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), 'spg-lazy-loading-'));
      // The published package is CommonJS, so load it that way instead of through Vite.
      compileLibrary(join(directory, 'dist'));
      symlinkSync(join(repositoryRoot, 'node_modules'), join(directory, 'node_modules'), 'junction');
    }, 30_000);

    afterAll(() => {
      rmSync(directory, { recursive: true, force: true });
    });

    it('should load the HTML and SVG parsers only when they are needed', () => {
      expect(run(PROBE)).toEqual({
        imported: [],
        rendered: [],
        sanitizedSvg: ['dompurify', 'jsdom', 'parse5'],
        requestedUrl: ['axios', 'dompurify', 'jsdom', 'parse5'],
        extractedTitle: 'Stubbed page',
        extractedUrl: ['axios', 'dompurify', 'jsdom', 'open-graph-scraper', 'parse5'],
      });
    });

    it('should survive parallel malformed overlays and still allow font setup', () => {
      expect(run(MALFORMED_OVERLAYS_PROBE)).toEqual({
        errors: Array.from({ length: 8 }, () => ErrorType.IMAGE_ERROR),
        // The missing file is reported, not that rendering has started.
        setupError: expect.stringContaining('Font file at index 0'),
      });
    });
  });

  describe('in process', () => {
    const PAGE_URL = 'http://93.184.216.34/';
    const get = vi.fn();
    const failToLoad = () => {
      throw new Error('Cannot find module');
    };

    beforeEach(() => {
      vi.resetModules();
      get.mockResolvedValue({ data: '<title>Page</title>', headers: {} });
      vi.doMock('axios', () => ({ default: { get } }));
    });

    afterEach(() => {
      for (const name of ['axios', 'open-graph-scraper', 'jsdom']) {
        vi.doUnmock(name);
      }
      vi.resetModules();
    });

    it('should report a module that cannot be loaded as an ordinary failure', async () => {
      vi.doMock('axios', failToLoad);
      vi.doMock('open-graph-scraper', failToLoad);
      vi.doMock('jsdom', failToLoad);
      const extractor = await import('../../src/core/metadata-extractor');
      const { validateSvgContent } = await import('../../src/utils/image-security');

      await expect(extractor.extractMetadata(PAGE_URL)).rejects.toMatchObject({
        name: 'PreviewGeneratorError',
        type: ErrorType.FETCH_ERROR,
        message: 'Failed to fetch data',
      });
      await expect(extractor.fetchImage(`${PAGE_URL}image.png`)).rejects.toMatchObject({
        name: 'PreviewGeneratorError',
        type: ErrorType.IMAGE_ERROR,
        message: 'Failed to fetch image',
      });
      await expect(validateSvgContent(Buffer.from('<svg/>'))).rejects.toMatchObject({
        name: 'PreviewGeneratorError',
        type: ErrorType.IMAGE_ERROR,
        message: expect.stringContaining('SVG sanitization failed'),
      });
    });

    it('should report a page parser that cannot be loaded as a parse failure', async () => {
      vi.doMock('open-graph-scraper', failToLoad);
      const { extractMetadata } = await import('../../src/core/metadata-extractor');

      await expect(extractMetadata(PAGE_URL)).rejects.toMatchObject({
        name: 'PreviewGeneratorError',
        type: ErrorType.FETCH_ERROR,
        message: 'Failed to parse metadata',
      });
    });

    it('should not count loading against the request deadline', async () => {
      vi.doMock('axios', async () => {
        await new Promise(settle => setTimeout(settle, 300));
        return { default: { get } };
      });
      const { extractMetadata } = await import('../../src/core/metadata-extractor');

      await expect(extractMetadata(PAGE_URL, { timeout: 200 })).resolves.toMatchObject({
        title: 'Page',
      });
    });

    it('should share one sanitizer between concurrent first calls until it is due for renewal', async () => {
      const windows = vi.fn();
      vi.doMock('jsdom', async () => {
        const { JSDOM } = await vi.importActual<typeof import('jsdom')>('jsdom');
        return {
          JSDOM: class extends JSDOM {
            constructor(html?: string) {
              super(html);
              windows();
            }
          },
        };
      });
      const { validateSvgContent } = await import('../../src/utils/image-security');
      const sanitize = (count: number) =>
        Promise.all(
          Array.from({ length: count }, () =>
            validateSvgContent(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))
          )
        );

      await sanitize(10);
      expect(windows).toHaveBeenCalledTimes(1);
      await sanitize(990);
      expect(windows).toHaveBeenCalledTimes(1);
      await sanitize(10);
      expect(windows).toHaveBeenCalledTimes(2);
    });

    it('should keep the findings of concurrent sanitizations apart', async () => {
      const { validateSvgContent } = await import('../../src/utils/image-security');
      const svg = (content: string) =>
        Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`);

      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) =>
          validateSvgContent(svg(index % 2 ? '<script>x</script>' : '<rect/>'))
        )
      );

      expect(results.map(result => result.status)).toEqual(
        Array.from({ length: 20 }, (_, index) => (index % 2 ? 'rejected' : 'fulfilled'))
      );
    });
  });
});
