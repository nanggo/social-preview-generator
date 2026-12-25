/**
 * Social Preview Generator
 * Generate beautiful social media preview images from any URL
 */

import {
  PreviewOptions,
  PreviewMetadataInput,
  SanitizedOptions,
  ExtractedMetadata,
  GeneratedPreview,
  TemplateConfig,
  ErrorType,
  PreviewGeneratorError,
} from './types';
import { extractMetadata, validateMetadata, applyFallbacks } from './core/metadata-extractor';
import {
  createFallbackImageWithDetails,
  DEFAULT_DIMENSIONS,
  renderImage,
} from './core/image-generator';
import { templates } from './templates/registry';
import {
  normalizeMetadataForRendering,
  sanitizeOptions,
  validateTemplateConfig,
  validateUrlInput,
} from './utils/validators';
import { initializeSharpSecurity } from './utils/image-security';
import { resolveRequestFonts } from './core/font-setup';
import { withPreviewCache, type ProducedPreview } from './utils/preview-cache';
import { startCacheCleanup, isCacheCleanupRunning } from './utils/cache';
import { createSafeErrorDetails } from './utils/network-diagnostics';

// Initialize Sharp security settings (no side-effect timers at import time)
initializeSharpSecurity();

export * from './exports';

// Note: Sharp caching utilities (createCachedSVG, createCachedCanvas) are used internally
// Direct Sharp instance creation is now recommended over pooling for better reliability

const FALLBACK_PREVIEW_CACHE_TTL_MS = 30_000;

function createFinalOptions(options: PreviewOptions = {}): SanitizedOptions {
  return sanitizeOptions({
    template: 'modern',
    width: DEFAULT_DIMENSIONS.width,
    height: DEFAULT_DIMENSIONS.height,
    quality: 90,
    cache: false,
    ...options,
  });
}

function getTemplate(templateName: SanitizedOptions['template']): TemplateConfig {
  const template = templates[templateName || 'modern'];

  if (!template) {
    throw new PreviewGeneratorError(
      ErrorType.TEMPLATE_ERROR,
      `Template "${templateName}" not found`
    );
  }

  return template;
}

function createPreviewResult(
  buffer: Buffer,
  metadata: ExtractedMetadata,
  finalOptions: SanitizedOptions
): GeneratedPreview {
  return {
    buffer,
    format: 'jpeg',
    dimensions: {
      width: finalOptions.width || DEFAULT_DIMENSIONS.width,
      height: finalOptions.height || DEFAULT_DIMENSIONS.height,
    },
    metadata: { ...metadata },
    template: finalOptions.template || 'modern',
    cached: false,
  };
}

function createMetadataPreviewCacheKey(metadata: ExtractedMetadata): string {
  return `metadata:${JSON.stringify(metadata)}`;
}

async function renderPreviewFromMetadata(
  metadata: ExtractedMetadata,
  finalOptions: SanitizedOptions
): Promise<ProducedPreview> {
  const template = validateTemplateConfig(getTemplate(finalOptions.template));
  const rendered = await renderImage(metadata, template, finalOptions);
  // The renderer drops metadata.image only when the photo could not be used.
  const lostImage = Boolean(metadata.image) && !rendered.effectiveMetadata.image;
  return {
    preview: createPreviewResult(rendered.buffer, rendered.effectiveMetadata, finalOptions),
    ttlMs: lostImage ? FALLBACK_PREVIEW_CACHE_TTL_MS : undefined,
  };
}

async function renderPreviewFromUrl(
  normalizedUrl: string,
  finalOptions: SanitizedOptions
): Promise<ProducedPreview> {
  // Extract metadata from URL once
  let metadata: ExtractedMetadata;
  try {
    metadata = await extractMetadata(normalizedUrl, finalOptions.security);

    // Validate metadata
    if (!validateMetadata(metadata)) {
      // Apply fallbacks if metadata is incomplete
      metadata = applyFallbacks(metadata, normalizedUrl);
    }
  } catch (error) {
    // Input and security-policy violations must remain observable to callers.
    // Falling back here would turn a rejected URL (for example, HTTP in
    // HTTPS-only mode or a blocked SSRF target) into a successful response.
    if (
      error instanceof PreviewGeneratorError &&
      error.type === ErrorType.VALIDATION_ERROR
    ) {
      throw error;
    }

    // If metadata extraction fails completely, use fallback
    if (
      finalOptions.fallback?.strategy === 'generate' ||
      finalOptions.fallback?.strategy === 'auto'
    ) {
      const fallback = await createFallbackImageWithDetails(normalizedUrl, finalOptions);
      const fallbackResult: GeneratedPreview = {
        buffer: fallback.buffer,
        format: 'jpeg',
        dimensions: {
          width: finalOptions.width || DEFAULT_DIMENSIONS.width,
          height: finalOptions.height || DEFAULT_DIMENSIONS.height,
        },
        metadata: fallback.metadata,
        template: fallback.template,
        cached: false,
      };
      return { preview: fallbackResult, ttlMs: FALLBACK_PREVIEW_CACHE_TTL_MS };
    }
    throw error;
  }

  return renderPreviewFromMetadata(metadata, finalOptions);
}

/**
 * Generate a social preview image from a URL
 * @param url - The URL to generate preview for
 * @param options - Configuration options
 * @returns Buffer containing the generated image
 */
export async function generatePreview(url: string, options: PreviewOptions = {}): Promise<Buffer> {
  const result = await generatePreviewWithDetails(url, options);
  return result.buffer;
}

/**
 * Generate a social preview image from caller-provided metadata.
 * Use this for static/publish-time blog preview generation when metadata is already known.
 * @param metadata - Post/page metadata to render
 * @param options - Configuration options
 * @returns Buffer containing the generated image
 */
export async function generatePreviewFromMetadata(
  metadata: PreviewMetadataInput,
  options: PreviewOptions = {}
): Promise<Buffer> {
  const result = await generatePreviewFromMetadataWithDetails(metadata, options);
  return result.buffer;
}

/**
 * Generate an image with a caller-provided template.
 * Metadata text and template numbers are bounded before rendering. The optional
 * overlayGenerator is trusted caller code, while its SVG return value must be a
 * string no larger than 1 MiB in UTF-8 bytes.
 */
export async function generateImageWithTemplate(
  metadata: ExtractedMetadata,
  template: TemplateConfig,
  options: PreviewOptions
): Promise<Buffer> {
  const validatedOptions = sanitizeOptions(options);
  const normalizedMetadata = normalizeMetadataForRendering(metadata, 'custom');
  const validatedTemplate = validateTemplateConfig(template);
  const sanitizedOptions = resolveRequestFonts(validatedOptions);
  const rendered = await renderImage(
    normalizedMetadata,
    validatedTemplate,
    sanitizedOptions
  );
  return rendered.buffer;
}

/**
 * Generate preview with full result details
 */
export async function generatePreviewWithDetails(
  url: string,
  options: PreviewOptions = {}
): Promise<GeneratedPreview> {
  try {
    // Lazily start cache cleanup on first actual usage (not at import time)
    if (!isCacheCleanupRunning()) {
      startCacheCleanup();
    }

    const validatedOptions = createFinalOptions(options);
    const normalizedUrl = validateUrlInput(url, {
      httpsOnly: validatedOptions.security?.httpsOnly === true,
    });
    const finalOptions = resolveRequestFonts(validatedOptions);

    return await withPreviewCache(normalizedUrl, finalOptions, () =>
      renderPreviewFromUrl(normalizedUrl, finalOptions)
    );
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      'Failed to generate preview with details',
      createSafeErrorDetails(error)
    );
  }
}

/**
 * Generate a preview from caller-provided metadata with full result details.
 */
export async function generatePreviewFromMetadataWithDetails(
  metadataInput: PreviewMetadataInput,
  options: PreviewOptions = {}
): Promise<GeneratedPreview> {
  try {
    // Lazily start cache cleanup on first actual usage (not at import time)
    if (!isCacheCleanupRunning()) {
      startCacheCleanup();
    }

    const validatedOptions = createFinalOptions(options);
    const metadata = normalizeMetadataForRendering(metadataInput, 'direct');
    const finalOptions = resolveRequestFonts(validatedOptions);

    return await withPreviewCache(createMetadataPreviewCacheKey(metadata), finalOptions, () =>
      renderPreviewFromMetadata(metadata, finalOptions)
    );
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      'Failed to generate preview from metadata',
      createSafeErrorDetails(error)
    );
  }
}
