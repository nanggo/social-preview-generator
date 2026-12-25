/**
 * Image Generator Module
 * Handles image processing and generation using Sharp
 */

import type { Sharp } from 'sharp';
import { createSecureSharpInstance, secureResize, withSecureSharp } from '../utils/image-security';
import {
  ExtractedMetadata,
  PreviewOptions,
  TemplateConfig,
  ErrorType,
  PreviewGeneratorError,
} from '../types';
import { escapeXml, wrapText } from '../utils';
import { createCachedCanvas } from '../utils/sharp-cache';
import { SYSTEM_FONT_STACK, buildFontStack } from '../constants/fonts';
import { fetchImage } from './metadata-extractor';
import { beginFontAwareRender } from './font-setup';
import { renderOverlaySvg } from './overlay-generator';
import { createTextShadowFilter } from '../templates/shared';
import {
  createTransparentCanvas,
  normalizeMetadataForRendering,
  stripLeadingWww,
  validateColor,
  validateTemplateConfig,
} from '../utils/validators';
import { withPreparedRenderSlot, withRenderSlot } from '../utils/render-limiter';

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

/**
 * Generate image buffer from metadata and template
 */
export async function generateImage(
  metadata: ExtractedMetadata,
  template: TemplateConfig,
  options: PreviewOptions = {}
): Promise<Buffer> {
  const normalizedMetadata = normalizeMetadataForRendering(metadata, 'custom');
  const validatedTemplate = validateTemplateConfig(template);
  const width = options.width || DEFAULT_DIMENSIONS.width;
  const height = options.height || DEFAULT_DIMENSIONS.height;
  const quality = options.quality || 90;

  const renderPreparedImage = async (imageBuffer?: Buffer): Promise<Buffer> => {
    try {
      if (imageBuffer) {
        // A background image can itself contain text (SVG).
        beginFontAwareRender(options);
      }

      // Create base image or use existing image
      let baseImage: Sharp;

      if (imageBuffer) {
        // Use existing image as background
        baseImage = await processBackgroundImage(imageBuffer, width, height, validatedTemplate);
      } else {
        // Create blank canvas with gradient background or transparent canvas based on template settings
        if (validatedTemplate.imageProcessing?.requiresTransparentCanvas) {
          baseImage = createTransparentCanvas(width, height);
        } else {
          baseImage = await createBlankCanvas(width, height, options);
        }
      }

      // Generate text overlay SVG
      const overlayBuffer = await generateTextOverlay(
        normalizedMetadata,
        validatedTemplate,
        width,
        height,
        options
      );

      // Composite text overlay on base image
      const finalImage = await baseImage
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
          mozjpeg: true
        })
        .toBuffer();

      return finalImage;
    } catch (error) {
      if (error instanceof PreviewGeneratorError) {
        throw error;
      }
      throw new PreviewGeneratorError(ErrorType.IMAGE_ERROR, 'Failed to generate image', error);
    }
  };

  const imageUrl = normalizedMetadata.image;
  if (imageUrl) {
    return withPreparedRenderSlot(
      () => fetchImage(imageUrl),
      renderPreparedImage
    );
  }

  return withRenderSlot(() => renderPreparedImage());
}

/**
 * Process background image to fit dimensions with template-specific processing
 */
async function processBackgroundImage(
  imageBuffer: Buffer,
  width: number,
  height: number,
  template: TemplateConfig
): Promise<Sharp> {
  try {
    return await withSecureSharp(imageBuffer, async (image) => {
      // Apply template-specific image processing settings
      const imageProcessing = template.imageProcessing || {};

      // Use secure resize function
      let processedImage = secureResize(image, width, height, {
        fit: 'cover',
        position: 'center',
      });

      // Apply template-specific blur if specified
      const blurRadius = imageProcessing.blur ?? template.effects?.blur?.radius ?? 2;
      if (blurRadius > 0) {
        processedImage = processedImage.blur(blurRadius);
      }

      const contrast = imageProcessing.contrast ?? 1;
      if (contrast !== 1) {
        processedImage = processedImage.pipelineColourspace('srgb')
          .linear(contrast, 128 * (1 - contrast));
      }

      // Apply template-specific brightness and saturation together for efficiency
      const brightness = imageProcessing.brightness !== undefined ? imageProcessing.brightness : 0.7;

      const saturation = imageProcessing.saturation;

      // Apply modulation only once with all necessary changes
      if (brightness !== 1 || saturation !== undefined) {
        const modulateOptions: { brightness?: number; saturation?: number } = {};

        if (brightness !== 1) {
          modulateOptions.brightness = brightness;
        }

        if (saturation !== undefined) {
          modulateOptions.saturation = saturation;
        }

        processedImage = processedImage.modulate(modulateOptions);
      }

      // Keep Sharp's post-composite linear operation off the later text overlay.
      return contrast !== 1
        ? createSecureSharpInstance(await processedImage.png().toBuffer())
        : processedImage;
    });
  } catch (error) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      'Failed to process background image',
      error
    );
  }
}

/**
 * Create blank canvas with gradient background
 * Uses caching for better performance with repeated requests
 */
export async function createBlankCanvas(
  width: number,
  height: number,
  options: PreviewOptions
): Promise<Sharp> {
  // Validate colors before using them in SVG
  const backgroundColor = validateColor(options.colors?.background || '#1a1a2e');
  const accentColor = validateColor(options.colors?.accent || '#16213e');

  // Use cached canvas creation for performance
  return createCachedCanvas(width, height, {
    colors: {
      background: backgroundColor,
      accent: accentColor
    }
  });
}

/**
 * Generate text overlay SVG
 */
async function generateTextOverlay(
  metadata: ExtractedMetadata,
  template: TemplateConfig,
  width: number,
  height: number,
  options: PreviewOptions
): Promise<Buffer> {
  const sansFontStack = buildFontStack(options.fonts, SYSTEM_FONT_STACK);
  const padding = template.layout.padding || 60;
  const textColor = validateColor(options.colors?.text || '#ffffff');

  // Calculate text dimensions
  const maxTitleWidth = width - padding * 2;
  const maxDescWidth = width - padding * 2;

  // Typography settings
  const titleFontSize = template.typography.title.fontSize || 48;
  const titleLineHeight = template.typography.title.lineHeight || 1.2;
  const descFontSize = template.typography.description?.fontSize || 24;
  const descLineHeight = template.typography.description?.lineHeight || 1.4;
  const siteNameFontSize = template.typography.siteName?.fontSize || 20;

  // Truncate and wrap text
  const titleLines = wrapText(
    metadata.title,
    maxTitleWidth,
    titleFontSize,
    template.typography.title.maxLines || 2
  );
  const descLines = metadata.description
    ? wrapText(
        metadata.description,
        maxDescWidth,
        descFontSize,
        template.typography.description?.maxLines || 2
      )
    : [];

  // Calculate positions
  const titleY = calculateTitlePosition(
    height,
    padding,
    titleLines.length,
    titleFontSize,
    titleLineHeight,
    template.layout.titlePosition
  );
  const descY = titleY + titleLines.length * titleFontSize * titleLineHeight + 20;
  const siteNameY = height - padding - 10;

  // Create overlay SVG
  const overlaySvg = `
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
            font-size: ${siteNameFontSize}px; 
            font-weight: 600; 
            fill: ${textColor};
            opacity: 0.8;
          }
        </style>
        <linearGradient id="overlayGradient" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" style="stop-color:rgba(0,0,0,0.6);stop-opacity:1" />
          <stop offset="100%" style="stop-color:rgba(0,0,0,0.2);stop-opacity:1" />
        </linearGradient>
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
      
      <!-- Semi-transparent overlay for better text readability -->
      ${metadata.image ? `<rect width="${width}" height="${height}" fill="url(#overlayGradient)"/>` : ''}
      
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

  return renderOverlaySvg(overlaySvg, options);
}

/**
 * Calculate title position based on layout configuration
 */
function calculateTitlePosition(
  height: number,
  padding: number,
  lineCount: number,
  fontSize: number,
  lineHeight: number,
  position?: 'top' | 'center' | 'bottom' | 'left' | 'right'
): number {
  const totalTextHeight = lineCount * fontSize * lineHeight;

  switch (position) {
    case 'top':
      return padding + fontSize;
    case 'bottom':
      return height - padding - totalTextHeight;
    case 'left':
    case 'right':
    case 'center':
    default:
      return (height - totalTextHeight) / 2 + fontSize;
  }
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

    // Use a simple template for fallback
    const fallbackTemplate: TemplateConfig = {
      name: 'fallback',
      layout: {
        padding: 60,
        titlePosition: 'center',
      },
      typography: {
        title: {
          fontSize: 42,
          fontWeight: '600',
          lineHeight: 1.3,
          maxLines: 2,
        },
        description: {
          fontSize: 22,
          lineHeight: 1.4,
          maxLines: 1,
        },
      },
    };

    const buffer = await generateImage(fallbackMetadata, fallbackTemplate, options);

    return {
      buffer,
      metadata: { ...fallbackMetadata },
      template: 'fallback',
    };
  } catch (error) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      'Failed to create fallback image',
      error
    );
  }
}
