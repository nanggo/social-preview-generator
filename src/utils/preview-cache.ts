import crypto from 'crypto';
import { GeneratedPreview, PreviewOptions } from '../types';
import { PREVIEW_CACHE_MAX_ENTRY_BYTES, previewCache } from './cache';

export interface ProducedPreview {
  preview: GeneratedPreview;
  /** How long to keep the preview; defaults to the preview cache lifetime. */
  ttlMs?: number;
}

const inflightPreviews = new Map<string, Promise<GeneratedPreview>>();

function cloneGeneratedPreview(preview: GeneratedPreview): GeneratedPreview {
  return {
    ...preview,
    buffer: Buffer.from(preview.buffer),
    dimensions: { ...preview.dimensions },
    metadata: { ...preview.metadata },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeForCache(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    // Keep array length stable; `JSON.stringify` will convert `undefined` entries to `null`.
    return value.map(normalizeForCache);
  }

  // Preserve non-plain objects so `JSON.stringify` can apply `toJSON` (e.g. Date -> ISO string).
  if (!isPlainObject(value)) {
    return value;
  }

  const record = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const normalized = normalizeForCache(record[key]);
    if (normalized === undefined) continue;
    output[key] = normalized;
  }
  return output;
}

function createPreviewCacheKey(url: string, options: PreviewOptions): string | undefined {
  try {
    const optionsWithoutCache: PreviewOptions = { ...options };
    delete optionsWithoutCache.cache;
    const normalized = normalizeForCache({ url, options: optionsWithoutCache });
    const serialized = JSON.stringify(normalized) ?? 'null';
    return crypto.createHash('sha256').update(serialized).digest('hex');
  } catch {
    return undefined;
  }
}

export function getCachedPreview(url: string, options: PreviewOptions): GeneratedPreview | undefined {
  const key = createPreviewCacheKey(url, options);
  if (!key) return undefined;
  const cached = previewCache.get(key);
  return cached ? cloneGeneratedPreview(cached) : undefined;
}

export function setCachedPreview(
  url: string,
  options: PreviewOptions,
  preview: GeneratedPreview,
  ttlMs?: number
): void {
  const key = createPreviewCacheKey(url, options);
  if (!key) return;
  // Oversized previews still render successfully, but must not be cloned or retained.
  if (preview.buffer.byteLength > PREVIEW_CACHE_MAX_ENTRY_BYTES) return;
  previewCache.set(key, cloneGeneratedPreview(preview), ttlMs);
}

/**
 * Return the stored preview, else join an identical running render, else
 * produce and store it. Without `cache: true` this only calls `produce`.
 */
export async function withPreviewCache(
  url: string,
  options: PreviewOptions,
  produce: () => Promise<ProducedPreview>
): Promise<GeneratedPreview> {
  if (options.cache !== true) return (await produce()).preview;

  const cached = getCachedPreview(url, options);
  if (cached) return { ...cached, cached: true };

  const key = createPreviewCacheKey(url, options);
  if (!key) return (await produce()).preview;

  // The shared preview is never handed out itself: every caller gets a clone.
  const running = inflightPreviews.get(key);
  if (running) return cloneGeneratedPreview(await running);

  const rendering = produce().then(({ preview, ttlMs }) => {
    setCachedPreview(url, options, preview, ttlMs);
    return preview;
  });
  inflightPreviews.set(key, rendering);
  try {
    return cloneGeneratedPreview(await rendering);
  } finally {
    inflightPreviews.delete(key);
  }
}
