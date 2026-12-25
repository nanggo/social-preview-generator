/**
 * Image Generator Module
 * Handles image processing and generation using Sharp
 */

import {
  ExtractedMetadata,
  PreviewOptions,
  SanitizedOptions,
  TemplateConfig,
  ErrorType,
  PreviewGeneratorError,
} from '../types';
import { escapeXml, wrapText } from '../utils';
import { SYSTEM_FONT_STACK, buildFontStack } from '../constants/fonts';
import { beginFontAwareRender } from './font-setup';
import { generateDefaultOverlay, renderOverlaySvg } from './overlay-generator';
import {
  prepareImageForTemplate,
  processImageForTemplate,
  type PreparedTemplateImage,
  type ProcessedTemplateImage,
} from './template-image-processing';
import { createTextShadowFilter } from '../templates/shared';
import {
  normalizeMetadataForRendering,
  stripLeadingWww,
  validateColor,
} from '../utils/validators';
import { withPreparedRenderSlot, withRenderSlot } from '../utils/render-limiter';
import { isSharpProcessingTimeout } from '../utils/sharp-timeout';
import { createSafeErrorDetails } from '../utils/network-diagnostics';

/**
 * Default dimensions for social media preview images
 */
export const DEFAULT_DIMENSIONS = {
  width: 1200,
  height: 630,
};

export interface FallbackImageResult {
  buffer: Buffer;
  metadata: ExtractedMetadata;
  template: 'fallback';
}

interface RenderedImage {
  buffer: Buffer;
  effectiveMetadata: ExtractedMetadata;
}

async function createOverlayBuffer(
  effectiveMetadata: ExtractedMetadata,
  template: TemplateConfig,
  width: number,
  height: number,
  sanitizedOptions: SanitizedOptions
): Promise<Buffer> {
  if (template.overlayGenerator) {
    let overlaySvg: string;
    try {
      const overlayResult: unknown = template.overlayGenerator(
        effectiveMetadata,
        width,
        height,
        sanitizedOptions,
        template
      );
      const resultType = typeof overlayResult;
      if (
        (resultType === 'object' && overlayResult !== null) ||
        resultType === 'function'
      ) {
        const then = (overlayResult as { then?: unknown }).then;
        if (typeof then === 'function') {
          // The public callback contract is synchronous. Consume rejected
          // thenables immediately so a JavaScript caller cannot turn invalid
          // callback output into an unhandled rejection containing secrets.
          void Promise.resolve(overlayResult).catch(() => undefined);
          throw new Error('Asynchronous overlay generators are not supported');
        }
      }
      overlaySvg = overlayResult as string;
    } catch {
      // Caller callbacks are trusted code, but their exceptions may contain
      // secrets or attacker-derived metadata. Do not preserve any fields.
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        'Failed to generate image with template'
      );
    }
    // Materialize custom SVG overlays before entering the background-image
    // retry path. Otherwise Sharp can defer an SVG parse error until the final
    // composite and incorrectly classify it as a failed background image.
    return renderOverlaySvg(overlaySvg, sanitizedOptions);
  }

  return generateDefaultOverlay(effectiveMetadata, template, width, height, sanitizedOptions);
}

function renderProcessedImage(
  processedImage: ProcessedTemplateImage,
  overlayBuffer: Buffer,
  quality: number
): Promise<Buffer> {
  return processedImage.baseImage
    .composite([
      {
        input: overlayBuffer,
        top: 0,
        left: 0,
      },
    ])
    .jpeg({
      quality,
      progressive: true,
      mozjpeg: true,
    })
    .toBuffer();
}

/**
 * Internal image generation with pre-validated options (skips redundant validation)
 */
export async function renderImage(
  metadata: ExtractedMetadata,
  template: TemplateConfig,
  sanitizedOptions: SanitizedOptions
): Promise<RenderedImage> {
  const width = sanitizedOptions.width || DEFAULT_DIMENSIONS.width;
  const height = sanitizedOptions.height || DEFAULT_DIMENSIONS.height;
  const quality = sanitizedOptions.quality || 90;

  const renderPreparedImage = async (
    preparedImage: PreparedTemplateImage
  ): Promise<RenderedImage> => {
    try {
      if (preparedImage.imageBuffer) {
        // A background image can itself contain text (SVG).
        beginFontAwareRender(sanitizedOptions);
      }

      let processedImage = await processImageForTemplate(
        preparedImage,
        template,
        width,
        height,
        sanitizedOptions
      );
      let overlayBuffer = await createOverlayBuffer(
        processedImage.effectiveMetadata,
        template,
        width,
        height,
        sanitizedOptions
      );

      let finalImage: Buffer;
      try {
        finalImage = await renderProcessedImage(processedImage, overlayBuffer, quality);
      } catch (processingError) {
        if (!processedImage.usedBackgroundImage || isSharpProcessingTimeout(processingError)) {
          throw processingError;
        }

        // Sharp evaluates image pipelines lazily, so decoding/resizing can fail
        // only while producing the final buffer. Retry once with the same
        // metadata minus the failed background image. Native Sharp timeouts are
        // never retried because doing so doubles work after resource exhaustion.
        processedImage = await processImageForTemplate(
          {
            effectiveMetadata: { ...processedImage.effectiveMetadata, image: undefined },
          },
          template,
          width,
          height,
          sanitizedOptions
        );
        overlayBuffer = await createOverlayBuffer(
          processedImage.effectiveMetadata,
          template,
          width,
          height,
          sanitizedOptions
        );
        finalImage = await renderProcessedImage(processedImage, overlayBuffer, quality);
      }

      return {
        buffer: finalImage,
        effectiveMetadata: processedImage.effectiveMetadata,
      };
    } catch (error) {
      if (error instanceof PreviewGeneratorError) {
        throw error;
      }
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        'Failed to generate image with template',
        createSafeErrorDetails(error)
      );
    }
  };

  if (template.layout.imagePosition !== 'none' && metadata.image) {
    return withPreparedRenderSlot(
      () => prepareImageForTemplate(metadata, template, sanitizedOptions),
      renderPreparedImage
    );
  }

  const preparedImage = await prepareImageForTemplate(metadata, template, sanitizedOptions);
  return withRenderSlot(() => renderPreparedImage(preparedImage));
}

const fallbackTemplate = {
  name: 'fallback',
  layout: {
    padding: 60,
  },
  typography: {
    title: {
      fontSize: 42,
      lineHeight: 1.3,
      maxLines: 2,
    },
    description: {
      fontSize: 22,
      lineHeight: 1.4,
      maxLines: 1,
    },
  },
  overlayGenerator: generateFallbackOverlay,
} satisfies TemplateConfig;

/**
 * Generate fallback template SVG overlay
 */
function generateFallbackOverlay(
  metadata: ExtractedMetadata,
  width: number,
  height: number,
  options: SanitizedOptions
): string {
  const sansFontStack = buildFontStack(options.fonts, SYSTEM_FONT_STACK);
  const { padding } = fallbackTemplate.layout;
  const textColor = validateColor(options.colors?.text || '#ffffff');

  // Typography settings
  const { title, description } = fallbackTemplate.typography;
  const { fontSize: titleFontSize, lineHeight: titleLineHeight } = title;
  const { fontSize: descFontSize, lineHeight: descLineHeight } = description;

  // Truncate and wrap text
  const maxTextWidth = width - padding * 2;
  const titleLines = wrapText(metadata.title, maxTextWidth, titleFontSize, title.maxLines);
  const descLines = metadata.description
    ? wrapText(metadata.description, maxTextWidth, descFontSize, description.maxLines)
    : [];

  // Calculate positions
  const titleHeight = titleLines.length * titleFontSize * titleLineHeight;
  const titleY = (height - titleHeight) / 2 + titleFontSize;
  const descY = titleY + titleHeight + 20;
  const siteNameY = height - padding - 10;

  return `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <style>
          .title { 
            font-family: ${sansFontStack}; 
            font-size: ${titleFontSize}px; 
            font-weight: 700; 
            fill: ${textColor};
            filter: url(#titleShadow);
          }
          .description { 
            font-family: ${sansFontStack}; 
            font-size: ${descFontSize}px; 
            font-weight: 400; 
            fill: ${textColor};
            opacity: 0.9;
            filter: url(#descriptionShadow);
          }
          .siteName { 
            font-family: ${sansFontStack}; 
            font-size: 20px;
            font-weight: 600; 
            fill: ${textColor};
            opacity: 0.8;
          }
        </style>
        ${createTextShadowFilter({
          id: 'titleShadow',
          canvasWidth: width,
          firstBaselineY: titleY,
          lineCount: titleLines.length,
          fontSize: titleFontSize,
          lineHeight: titleLineHeight,
          dy: 2,
          stdDeviation: 4,
          color: 'rgba(0,0,0,0.3)',
        })}
        ${createTextShadowFilter({
          id: 'descriptionShadow',
          canvasWidth: width,
          firstBaselineY: descY,
          lineCount: descLines.length,
          fontSize: descFontSize,
          lineHeight: descLineHeight,
          dy: 1,
          stdDeviation: 2,
          color: 'rgba(0,0,0,0.3)',
        })}
      </defs>
      
      <!-- Title -->
      ${titleLines
        .map(
          (line, index) => `
        <text x="${padding}" y="${titleY + index * titleFontSize * titleLineHeight}" class="title">
          ${escapeXml(line)}
        </text>
      `
        )
        .join('')}
      
      <!-- Description -->
      ${descLines
        .map(
          (line, index) => `
        <text x="${padding}" y="${descY + index * descFontSize * descLineHeight}" class="description">
          ${escapeXml(line)}
        </text>
      `
        )
        .join('')}
      
      <!-- Site name / Domain -->
      ${
        metadata.siteName
          ? `
        <text x="${padding}" y="${siteNameY}" class="siteName">
          ${escapeXml(metadata.siteName.toUpperCase())}
        </text>
      `
          : ''
      }
      
      <!-- Decorative elements -->
      <rect x="${padding}" y="${titleY - titleFontSize - 10}" width="60" height="4" fill="${validateColor(options.colors?.accent || '#4a9eff')}" rx="2"/>
    </svg>
  `;
}

/**
 * Create fallback image when no metadata is available
 */
export async function createFallbackImage(
  url: string,
  options: PreviewOptions = {}
): Promise<Buffer> {
  const result = await createFallbackImageWithDetails(url, options);
  return result.buffer;
}

/**
 * Create a fallback image and report the exact render inputs.
 */
export async function createFallbackImageWithDetails(
  url: string,
  options: PreviewOptions = {}
): Promise<FallbackImageResult> {
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname;

    // Create simple fallback metadata
    const fallbackMetadata: ExtractedMetadata = {
      title: options.fallback?.text || domain,
      description: `Visit ${domain} for more information`,
      url,
      domain,
      siteName: stripLeadingWww(domain),
    };

    const { buffer } = await renderImage(
      normalizeMetadataForRendering(fallbackMetadata, 'custom'),
      fallbackTemplate,
      // Pass the caller's own object: font setup is tracked by its identity.
      options as SanitizedOptions
    );

    return {
      buffer,
      metadata: { ...fallbackMetadata },
      template: 'fallback',
    };
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      'Failed to create fallback image',
      error
    );
  }
}
