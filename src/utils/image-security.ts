/**
 * Image security utilities and Sharp configuration
 * Prevents pixel bomb attacks and validates image dimensions
 */

import sharp, { type ResizeOptions, type Sharp } from 'sharp';
import { PreviewGeneratorError, ErrorType } from '../types';
import type { Config, DOMPurify } from 'dompurify';
import * as os from 'os';
import { getCachedMetadata, metadataCache } from './sharp-cache';
import { logger } from './logger';
import {
  MAX_INPUT_PIXELS,
  MAX_IMAGE_WIDTH,
  MAX_IMAGE_HEIGHT,
  MAX_FILE_SIZE,
  MAX_SVG_SIZE,
  MAX_DPI,
  PROCESSING_TIMEOUT,
  ALLOWED_IMAGE_FORMATS,
  ALLOWED_SVG_TAGS,
  SCREENED_SVG_TAGS,
  FORBIDDEN_SVG_TAGS,
  ALLOWED_SVG_ATTRIBUTES,
  URI_CHECKED_SVG_ATTRIBUTES,
  FORBIDDEN_SVG_ATTRIBUTES,
  ALLOWED_SVG_URI_PATTERN,
  ALLOWED_SVG_NAMESPACES,
  SHARP_CACHE_CONFIG,
  SHARP_SECURITY_CONFIG,
} from '../constants/security';
import { applySharpProcessingTimeout } from './sharp-timeout';

// Import centralized constants from security module
// All security limits are now defined in src/constants/security.ts

type AllowedImageFormat = typeof ALLOWED_IMAGE_FORMATS extends Set<infer T> ? T : never;

// DOMPurify applies ALLOWED_URI_REGEXP to every attribute that is not marked URI-safe.
// Preserve ordinary SVG geometry/text values while keeping paint attributes subject to
// the external-reference policy because fill and stroke may contain url(...) values.
const URI_CHECKED_ATTRIBUTE_NAMES = new Set<string>(URI_CHECKED_SVG_ATTRIBUTES);
const NON_URI_SVG_ATTRIBUTES = ALLOWED_SVG_ATTRIBUTES.filter(
  attribute => !URI_CHECKED_ATTRIBUTE_NAMES.has(attribute)
);

// Do not add USE_PROFILES: DOMPurify ignores ALLOWED_TAGS and ALLOWED_ATTR when it is set.
const SVG_SANITIZER_CONFIG: Config = {
  // KEEP_CONTENT: false drops text nodes unless '#text' is listed
  ALLOWED_TAGS: ['#text', ...ALLOWED_SVG_TAGS],
  ALLOWED_ATTR: [...ALLOWED_SVG_ATTRIBUTES],
  ADD_URI_SAFE_ATTR: NON_URI_SVG_ATTRIBUTES,
  // Allow colors and local fragment references, but no external resources
  ALLOWED_URI_REGEXP: ALLOWED_SVG_URI_PATTERN,

  // Explicitly forbid dangerous tags (in addition to not allowing them)
  FORBID_TAGS: [...FORBIDDEN_SVG_TAGS],

  // Explicitly forbid dangerous attributes
  FORBID_ATTR: [...FORBIDDEN_SVG_ATTRIBUTES],
  // Security-hardened configuration
  KEEP_CONTENT: false,           // Don't keep content of removed elements
  RETURN_DOM: false,            // Return string, not DOM
  RETURN_DOM_FRAGMENT: false,   // Return string, not DOM fragment
  SANITIZE_DOM: true,           // Sanitize DOM properties
  WHOLE_DOCUMENT: false,        // Only sanitize fragment
  FORCE_BODY: false,            // Don't wrap in body
  SAFE_FOR_TEMPLATES: false,    // More restrictive parsing
  ALLOW_DATA_ATTR: false,       // Block data-* attributes (can store scripts)
  ALLOW_ARIA_ATTR: false,       // Block aria-* attributes, which bypass ALLOWED_ATTR
  ALLOW_UNKNOWN_PROTOCOLS: false, // Block unknown protocols
  ALLOWED_NAMESPACES: [...ALLOWED_SVG_NAMESPACES], // Only SVG namespace
};

const SCREENED_TAG_NAMES = new Set<string>(SCREENED_SVG_TAGS.map(tag => tag.toLowerCase()));
const ALLOWED_TAG_NAMES = new Set<string>(ALLOWED_SVG_TAGS.map(tag => tag.toLowerCase()));
const FORBIDDEN_ATTRIBUTE_NAMES = new Set<string>(FORBIDDEN_SVG_ATTRIBUTES);

interface FileTypeResult {
  readonly ext: string;
  readonly mime: string;
}

interface FileTypeModule {
  fileTypeFromBuffer(buffer: Uint8Array | ArrayBuffer): Promise<FileTypeResult | undefined>;
}

type NativeImport = (specifier: string) => Promise<unknown>;

// Singleton JSDOM/DOMPurify instance to avoid expensive re-creation per call.
// Periodically recreated to prevent JSDOM window memory accumulation in long-running processes.
let cachedPurify: DOMPurify | null = null;
let purifyCallCount = 0;
const PURIFY_RECREATE_THRESHOLD = 1000;

// Loaded on first use: jsdom takes most of the package's import time and memory.
async function getDOMPurify(): Promise<DOMPurify> {
  const { JSDOM } = await import('jsdom');
  const { default: createDOMPurify } = await import('dompurify');

  // No await below, so concurrent callers share one instance and its call count
  if (!cachedPurify || purifyCallCount >= PURIFY_RECREATE_THRESHOLD) {
    const window = new JSDOM('').window;
    cachedPurify = createDOMPurify(window);
    purifyCallCount = 0;
  }
  purifyCallCount++;
  return cachedPurify;
}

// Cache file-type module to avoid repeated dynamic imports.
// Keep native import() intact because file-type is ESM-only while this package emits CommonJS.
const nativeImport = new Function('specifier', 'return import(specifier)') as NativeImport;
let fileTypeModule: FileTypeModule | null = null;
let fileTypeImportPromise: Promise<FileTypeModule> | null = null;

/**
 * Initialize Sharp with security settings
 * Should be called once at application startup
 */
export function initializeSharpSecurity(): void {
  try {
    // Set concurrency limit to prevent resource exhaustion
    // Lower concurrency for security (prevents DoS through resource exhaustion)
    sharp.concurrency(Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))));
    
    // Set global Sharp settings for security
    sharp.simd(true); // Enable SIMD acceleration for performance
    
    // Cache configuration: Balance security and performance
    // - Use limited memory cache for performance (controlled memory usage)
    // - Disable file cache for security (prevent cache-based attacks)
    sharp.cache({
      memory: SHARP_CACHE_CONFIG.memory,
      files: SHARP_CACHE_CONFIG.files,
      items: SHARP_CACHE_CONFIG.items,
    });
  } catch (error) {
    // Silently fail if Sharp configuration is not supported
    // eslint-disable-next-line no-console
    console.warn('Could not configure Sharp security settings:', error);
  }
}

/**
 * Validate image buffer before processing and return the safe bytes to process.
 * SVG input may be sanitized, while raster input is returned unchanged.
 */
export async function validateImageBuffer(
  imageBuffer: Buffer,
  allowSvg: boolean = false
): Promise<Buffer> {
  // Check file size
  if (imageBuffer.length > MAX_FILE_SIZE) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `Image file too large: ${imageBuffer.length} bytes. Maximum allowed: ${MAX_FILE_SIZE} bytes.`
    );
  }

  // Special-case SVG first (text-based, not reliably detected by magic bytes)
  const isSvgCandidate =
    allowSvg && imageBuffer.toString('utf8', 0, 512).toLowerCase().includes('<svg');
  if (isSvgCandidate) {
    return validateSvgContent(imageBuffer); // Skip Sharp validation for SVG
  }

  // Hybrid validation: try file-type first, fallback to magic bytes
  await validateImageFormat(imageBuffer);

  try {
    // Get metadata with strict error handling for security - use cached version for performance
    // Use imported getCachedMetadata function
    const metadata = await getCachedMetadata(imageBuffer);

    // Check if dimensions are valid
    if (!metadata.width || !metadata.height) {
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        'Could not determine image dimensions'
      );
    }

    // Check maximum dimensions
    if (metadata.width > MAX_IMAGE_WIDTH || metadata.height > MAX_IMAGE_HEIGHT) {
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        `Image dimensions too large: ${metadata.width}x${metadata.height}. Maximum allowed: ${MAX_IMAGE_WIDTH}x${MAX_IMAGE_HEIGHT}`
      );
    }

    // Check total pixel count (additional protection)
    const totalPixels = metadata.width * metadata.height;
    if (totalPixels > MAX_INPUT_PIXELS) {
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        `Image has too many pixels: ${totalPixels}. Maximum allowed: ${MAX_INPUT_PIXELS}`
      );
    }

    // Sharp format validation - ensure it's a recognized image format (whitelist approach)
    if (metadata.format && !ALLOWED_IMAGE_FORMATS.has(metadata.format as AllowedImageFormat)) {
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        `Unsupported image format detected by Sharp: ${metadata.format}. Allowed formats: ${Array.from(ALLOWED_IMAGE_FORMATS).join(', ')}`
      );
    }
    
    // Additional security checks on metadata
    if (metadata.density && metadata.density > MAX_DPI) {
      // Extremely high DPI can cause memory exhaustion
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        `Image DPI too high: ${metadata.density}. Maximum allowed: ${MAX_DPI} DPI`
      );
    }

    // Retain only accepted validation fields, never decompressed image profiles.
    metadataCache.cacheMetadata(imageBuffer, metadata);
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }

    // Sharp couldn't process the file - likely malformed or not an image
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `Invalid or corrupted image file: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return imageBuffer;
}

/**
 * Validate image format using hybrid approach: file-type with magic bytes fallback
 */
async function validateImageFormat(imageBuffer: Buffer): Promise<void> {
  const ALLOWED_MIME_TYPES = new Set<string>([
    'image/jpeg',
    'image/jpg', // Non-standard but sent by some servers
    'image/png',
    'image/gif',
    'image/webp',
    'image/bmp',
    'image/tiff',
  ]);

  // First attempt: Use file-type library for robust detection
  try {
    // Use cached module or import if not cached
    if (!fileTypeModule) {
      if (!fileTypeImportPromise) {
        fileTypeImportPromise = nativeImport('file-type').then((module) => module as FileTypeModule);
      }
      fileTypeModule = await fileTypeImportPromise;
    }
    
    const { fileTypeFromBuffer } = fileTypeModule;
    const detected = await fileTypeFromBuffer(imageBuffer);

    if (detected) {
      if (!ALLOWED_MIME_TYPES.has(detected.mime)) {
        throw new PreviewGeneratorError(
          ErrorType.IMAGE_ERROR,
          `Unsupported image format detected by file-type: ${detected.mime}. Only JPEG, PNG, WebP, GIF, BMP, and TIFF are supported.`
        );
      }

      // file-type succeeded
      return;
    }

    // Some valid-but-minimal fixtures are not classifiable by file-type.
    // Let the manual magic-byte fallback below make the final decision.
  } catch (error) {
    // If it's already our error, re-throw
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    
    // file-type failed (module not found, etc.), try magic bytes fallback
    logger.debug('file-type validation failed, falling back to magic bytes', {
      operation: 'image-validation',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // Fallback: Manual magic bytes validation
  const header = imageBuffer.subarray(0, 16);
  
  const isJPEG = header[0] === 0xFF && header[1] === 0xD8;
  const isPNG = header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4E && header[3] === 0x47;
  const isWebP = header.indexOf(Buffer.from('WEBP')) !== -1;
  const isGIF = header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46;
  const isBMP = header[0] === 0x42 && header[1] === 0x4D;
  const isTIFF = (header[0] === 0x49 && header[1] === 0x49 && header[2] === 0x2A && header[3] === 0x00) ||
                 (header[0] === 0x4D && header[1] === 0x4D && header[2] === 0x00 && header[3] === 0x2A);

  if (!isJPEG && !isPNG && !isWebP && !isGIF && !isBMP && !isTIFF) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      'Unsupported image format detected by magic bytes fallback. Only JPEG, PNG, WebP, GIF, BMP, and TIFF are supported.'
    );
  }
}

/**
 * List the forbidden tags and attributes in an SVG element that DOMPurify dropped unread
 */
function listForbiddenContent(dropped: Element): string[] {
  const found: string[] = [];
  const pending = isSvgElement(dropped, SCREENED_TAG_NAMES) ? [dropped] : [];

  for (let element = pending.pop(); element; element = pending.pop()) {
    for (const { name, value } of element.attributes) {
      if (name.startsWith('on') || FORBIDDEN_ATTRIBUTE_NAMES.has(name)) {
        found.push(`${name}="${value}"`);
      }
    }

    // Not element.children: iterating it in jsdom takes quadratic time
    for (const node of element.childNodes) {
      if (node.nodeType !== 1) continue;
      const child = node as Element;
      if (isSvgElement(child, SCREENED_TAG_NAMES) || isSvgElement(child, ALLOWED_TAG_NAMES)) {
        pending.push(child);
      } else {
        found.push(`<${String(child.nodeName).toLowerCase()}>`);
      }
    }
  }

  return found;
}

function isSvgElement(node: Element, tagNames: ReadonlySet<string>): boolean {
  // Namespace first: form controls can shadow nodeName on HTML elements
  return (
    node.namespaceURI === ALLOWED_SVG_NAMESPACES[0] && tagNames.has(node.nodeName.toLowerCase())
  );
}

/**
 * Validate SVG content for security risks using DOMPurify and return cleaned bytes
 */
export async function validateSvgContent(svgBuffer: Buffer): Promise<Buffer> {
  const svgContent = svgBuffer.toString('utf8');

  // Check SVG size limits first
  if (svgContent.length > MAX_SVG_SIZE) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `SVG content too large: ${svgContent.length} characters. Maximum allowed: ${MAX_SVG_SIZE / (1024 * 1024)}MB`
    );
  }

  try {
    // Use cached DOMPurify singleton for performance
    const purify = await getDOMPurify();

    // Do not await between sanitize() and reading purify.removed: concurrent calls share it
    const cleanSvg = purify.sanitize(svgContent, SVG_SANITIZER_CONFIG);

    // Extract sanitization information from DOMPurify result, without the <body> wrapper that
    // it parses the SVG into and always reports as removed
    const sanitizationInfo = purify.removed.filter(
      item => !('element' in item && item.element.nodeName === 'BODY')
    );
    
    // Check if DOMPurify removed any potentially malicious content
    if (sanitizationInfo.length > 0) {
      // Log what was removed for security monitoring
      const removedElements = sanitizationInfo
        .map((item: unknown) => {
          if (!item || typeof item !== 'object') {
            return 'unknown';
          }

          const record = item as Record<string, unknown>;
          const element = record.element;
          const attribute = record.attribute;

          if (element && typeof element === 'object') {
            const tagName = (element as Record<string, unknown>).tagName;
            if (typeof tagName === 'string') {
              return `<${tagName.toLowerCase()}>`;
            }
          }

          if (attribute && typeof attribute === 'object') {
            const name = (attribute as Record<string, unknown>).name;
            const value = (attribute as Record<string, unknown>).value;
            if (typeof name === 'string' && typeof value === 'string') {
              return `${name}="${value}"`;
            }
          }

          return 'unknown';
        })
        .filter((item): item is string => item !== 'unknown')
        .concat(
          sanitizationInfo.flatMap(item =>
            'element' in item ? listForbiddenContent(item.element as Element) : []
          )
        );

      // Block SVG if dangerous elements/attributes were removed
      // Only block for truly dangerous content, not just structural HTML elements
      const criticalDangerousTags = ['<script', '<object', '<embed', '<iframe', '<link', '<meta'];
      const hasDangerousContent = removedElements.some((item: string) => {
        const lowerItem = item.toLowerCase();
        if (lowerItem.startsWith('<')) {
          // Tag elements: only check for critical security threats
          return criticalDangerousTags.some(tag => lowerItem.startsWith(tag));
        }
        // Attributes: check for event handlers or dangerous external references
        const trimmedItem = lowerItem.trim();
        return trimmedItem.startsWith('on') || 
               trimmedItem.startsWith('href=') || 
               trimmedItem.startsWith('xlink:href=') ||
               trimmedItem.startsWith('style=');
      });

      if (hasDangerousContent) {
        throw new PreviewGeneratorError(
          ErrorType.IMAGE_ERROR,
          `SVG blocked: potentially malicious content removed - ${removedElements.join(', ')}`
        );
      }

      // Log warning for other removed content (might be overly strict filtering)
      // Comments are removed too, but have no name to report
      if (removedElements.length > 0) {
        logger.warn('SVG sanitization removed elements', {
          operation: 'svg-sanitization',
          metadata: { removedElements },
        });
      }
    }

    // Validate that the result is still a valid SVG
    if (!cleanSvg.includes('<svg') && !cleanSvg.toLowerCase().includes('svg')) {
      throw new PreviewGeneratorError(
        ErrorType.IMAGE_ERROR,
        'SVG validation failed: content does not appear to be a valid SVG after sanitization'
      );
    }

    return Buffer.from(cleanSvg, 'utf8');
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }

    // DOMPurify failed - likely malformed or malicious SVG
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `SVG sanitization failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Check that generated SVG is well-formed XML by opening it without rendering.
 * Malformed XML is rejected before any text is laid out. An SVG without its own
 * size is measured, which does lay out text and initialize fonts.
 */
export async function isWellFormedSvg(svgContent: string, svgImage: Sharp): Promise<boolean> {
  try {
    await svgImage.metadata();
    return true;
  } catch {
    // Sharp also rejects well-formed SVG, for example over its pixel limit, and its
    // message is unreliable while other images fail. Let an XML parser decide.
    const { JSDOM } = await import('jsdom');
    try {
      // Encode like Sharp does, which replaces lone surrogates
      const xml = Buffer.from(svgContent).toString();
      new JSDOM(xml, { contentType: 'image/svg+xml' }).window.close();
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Create a secure Sharp instance with safety checks
 */
export function createSecureSharpInstance(imageBuffer: Buffer): Sharp {
  // This will be called after validateImageBuffer, so we know it's safe
  return applySharpProcessingTimeout(sharp(imageBuffer, SHARP_SECURITY_CONFIG));
}

/**
 * Open background images in display orientation before resizing and cropping.
 */
export async function withSecureSharp<T>(
  imageBuffer: Buffer,
  operation: (sharp: Sharp) => Promise<T>
): Promise<T> {
  const sharpInstance = applySharpProcessingTimeout(
    sharp(imageBuffer, { ...SHARP_SECURITY_CONFIG, autoOrient: true })
  );
  return await operation(sharpInstance);
}

/**
 * Safely resize image with dimension validation
 */
export function secureResize(
  sharpInstance: Sharp,
  width: number,
  height: number,
  options: ResizeOptions = {}
): Sharp {
  // Validate output dimensions
  if (width > MAX_IMAGE_WIDTH || height > MAX_IMAGE_HEIGHT) {
    throw new PreviewGeneratorError(
      ErrorType.VALIDATION_ERROR,
      `Output dimensions too large: ${width}x${height}. Maximum allowed: ${MAX_IMAGE_WIDTH}x${MAX_IMAGE_HEIGHT}`
    );
  }

  if (width < 1 || height < 1) {
    throw new PreviewGeneratorError(
      ErrorType.VALIDATION_ERROR,
      `Invalid output dimensions: ${width}x${height}. Must be positive integers.`
    );
  }

  return sharpInstance.resize(width, height, {
    fit: 'cover',
    position: 'center',
    withoutEnlargement: false,
    ...options,
  });
}

/**
 * Create a Sharp instance with metadata removal for privacy and security
 */
export function createSecureSharpWithCleanMetadata(imageBuffer: Buffer): Sharp {
  return applySharpProcessingTimeout(sharp(imageBuffer, SHARP_SECURITY_CONFIG))
    // Remove EXIF and other metadata by default - use empty metadata
    .withMetadata({});
}

/**
 * Execute a Sharp operation with direct instance creation and clean metadata
 * Use this for one-shot operations that need automatic cleanup
 */
export async function withSecureSharpCleanMetadata<T>(
  imageBuffer: Buffer,
  operation: (sharp: Sharp) => Promise<T>
): Promise<T> {
  const sharpInstance = applySharpProcessingTimeout(
    sharp(imageBuffer, SHARP_SECURITY_CONFIG)
  ).withMetadata({});
  return await operation(sharpInstance);
}

/**
 * Validate Sharp processing limits before operations
 */
export function validateSharpLimits(width: number, height: number): void {
  const totalPixels = width * height;
  
  if (totalPixels > MAX_INPUT_PIXELS) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `Operation would exceed pixel limit: ${totalPixels} > ${MAX_INPUT_PIXELS}`
    );
  }
  
  if (width > MAX_IMAGE_WIDTH || height > MAX_IMAGE_HEIGHT) {
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `Dimensions exceed limits: ${width}x${height}. Max: ${MAX_IMAGE_WIDTH}x${MAX_IMAGE_HEIGHT}`
    );
  }
}

/**
 * Export security constants for use in other modules
 */
export const IMAGE_SECURITY_LIMITS = {
  MAX_INPUT_PIXELS,
  MAX_IMAGE_WIDTH,
  MAX_IMAGE_HEIGHT,
  MAX_FILE_SIZE,
  MAX_SVG_SIZE,
  MAX_DPI,
  PROCESSING_TIMEOUT,
  ALLOWED_IMAGE_FORMATS: Array.from(ALLOWED_IMAGE_FORMATS),
} as const;
