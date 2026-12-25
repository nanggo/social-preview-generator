/**
 * Metadata Extractor Module
 * Extracts Open Graph and Twitter Card metadata from URLs
 */

import crypto from 'node:crypto';
import net from 'node:net';
import { ExtractedMetadata, ErrorType, PreviewGeneratorError, SecurityOptions } from '../types';
import {
  getDefaultFaviconUrl,
  normalizeMetadataForRendering,
  resolveHttpUrl,
  stripLeadingWww,
  validateRawUrlInput,
  validateUrlInput,
} from '../utils/validators';
import {
  getEnhancedSecureHttpAgent,
  getEnhancedSecureHttpsAgent,
  validateRequestSecurity,
} from '../utils/enhanced-secure-agent';
import { validateImageBuffer } from '../utils/image-security';
import { metadataCache } from '../utils/cache';
import { logger } from '../utils/logger';
import { MAX_TEXT_LENGTH } from '../constants/security';
import { sanitizeControlChars, truncateText } from '../utils/validators/text';
import {
  NetworkRequestAbortedError,
  NetworkRequestDeadlineError,
  NetworkRequestQueueFullError,
  runControlledNetworkRequest,
} from '../utils/network-request-control';
import { createSecurityPolicyError } from '../utils/security-policy-error';
import { createSafeErrorDetails, getSafeUrlOrigin } from '../utils/network-diagnostics';
import { decodeHtml } from '../utils/html-decoding';
import { reduceHtml } from '../utils/html-reduction';
import { isPrivateOrReservedIP } from '../utils/ip-validation';

// Allowed MIME types for images
const BASE_ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/tiff',
]);

// Maximum allowed image size (15MB)
const MAX_IMAGE_SIZE = 15 * 1024 * 1024;

function getNetworkControlErrorMessage(error: unknown): string | undefined {
  if (error instanceof NetworkRequestAbortedError) {
    return 'Network request aborted';
  }
  if (error instanceof NetworkRequestDeadlineError || error instanceof NetworkRequestQueueFullError) {
    return error.message;
  }
  return undefined;
}

function findValidationError(error: unknown): PreviewGeneratorError | undefined {
  const pending: unknown[] = [error];
  const visited = new Set<unknown>();

  while (pending.length > 0 && visited.size < 16) {
    const current = pending.shift();
    if (current === null || current === undefined || visited.has(current)) {
      continue;
    }
    visited.add(current);

    if (
      current instanceof PreviewGeneratorError &&
      current.type === ErrorType.VALIDATION_ERROR
    ) {
      return current;
    }

    if (typeof current === 'object') {
      const nested = current as { cause?: unknown; details?: unknown };
      if (nested.cause !== undefined) {
        pending.push(nested.cause);
      }
      if (nested.details !== undefined) {
        pending.push(nested.details);
      }
    }
  }

  return undefined;
}

/**
 * Build redirect validation callback for SSRF protection
 */
function createRedirectValidator(
  context: string,
  httpsOnly: boolean = false,
  onValidatedRedirect?: (url: string) => void
) {
  return (
    options: Record<string, unknown>,
    responseDetails: { headers: Record<string, string | string[]>; statusCode: number }
  ) => {
    if (typeof options.href !== 'string' || options.href.length === 0) {
      throw createSecurityPolicyError(
        `${context} blocked: canonical redirect URL is missing`
      );
    }

    const redirectUrl = options.href;
    let validatedRedirectUrl: string;
    try {
      const rawLocation = responseDetails.headers.location;
      if (typeof rawLocation === 'string') {
        validateRawUrlInput(rawLocation);
      } else if (Array.isArray(rawLocation)) {
        for (const location of rawLocation) validateRawUrlInput(location);
      }

      validatedRedirectUrl = validateUrlInput(redirectUrl, { httpsOnly });
      const hostname = new URL(validatedRedirectUrl).hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(hostname) !== 0 && isPrivateOrReservedIP(hostname)) {
        throw createSecurityPolicyError(`${context} to private or reserved IP blocked`);
      }
    } catch (error) {
      const policyMessage =
        error instanceof PreviewGeneratorError && error.message.includes('HTTPS-only')
          ? `${context} blocked by HTTPS-only mode`
          : `${context} to unsafe URL blocked`;
      throw createSecurityPolicyError(
        policyMessage,
        error
      );
    }

    onValidatedRedirect?.(validatedRedirectUrl);
  };
}

/**
 * Extract image URL from OG/Twitter image data that may be a string, object, or array
 */
function extractImageUrlFromData(data: unknown): string | undefined {
  if (Array.isArray(data)) {
    const first = data[0];
    if (typeof first === 'object' && first !== null && 'url' in first) {
      const url = (first as { url: unknown }).url;
      return typeof url === 'string' ? url : undefined;
    }
    if (typeof first === 'string') {
      return first;
    }
  } else if (typeof data === 'object' && data !== null && 'url' in data) {
    const url = (data as { url: unknown }).url;
    return typeof url === 'string' ? url : undefined;
  } else if (typeof data === 'string') {
    return data;
  }
  return undefined;
}

// In-flight request management to prevent cache stampede
// Limit the size to prevent memory exhaustion DoS attacks
const MAX_INFLIGHT_REQUESTS = 1000;
// Timeout for in-flight requests to prevent stuck promises from blocking the map indefinitely
const INFLIGHT_REQUEST_TIMEOUT = process.env.NODE_ENV === 'test' ? 1000 : 30000; // 1s for tests, 30s for production
const inflightRequests = new Map<string, Promise<ExtractedMetadata>>();
const requestKeySecret = crypto.randomBytes(32);

function createMetadataRequestKey(url: string, securityOptions?: SecurityOptions): string {
  const keyMaterial = JSON.stringify({
    url,
    security: {
      allowSvg: securityOptions?.allowSvg === true,
      httpsOnly: securityOptions?.httpsOnly === true,
      maxRedirects: securityOptions?.maxRedirects ?? 3,
      timeout: securityOptions?.timeout ?? 8000,
    },
  });

  return crypto.createHmac('sha256', requestKeySecret).update(keyMaterial).digest('hex');
}

function createRequestId(key: string): string {
  return `req_${key.slice(0, 16)}`;
}

/**
 * Get statistics about in-flight requests for monitoring/debugging
 * Keys are opaque, process-local request IDs. They never contain caller URLs
 * and are intentionally not stable across process restarts.
 */
export function getInflightRequestStats(): { 
  count: number; 
  keys: string[];
  maxLimit: number;
  utilizationPercent: number;
} {
  return {
    count: inflightRequests.size,
    keys: Array.from(inflightRequests.keys(), createRequestId),
    maxLimit: MAX_INFLIGHT_REQUESTS,
    utilizationPercent: Math.round((inflightRequests.size / MAX_INFLIGHT_REQUESTS) * 100)
  };
}

/**
 * Clear all in-flight requests (useful for testing or cleanup)
 * WARNING: This will cause pending requests to potentially duplicate work
 */
export function clearInflightRequests(): void {
  inflightRequests.clear();
}

/**
 * Test helper to access internal inflightRequests map
 * WARNING: Only for testing purposes
 */
export const __test_inflightRequests = process.env.NODE_ENV === 'test' ? inflightRequests : undefined;

/**
 * Extract metadata from a given URL
 * @param url - The URL to extract metadata from
 * @param securityOptions - Security configuration options
 * @returns Extracted metadata object
 */
export async function extractMetadata(url: string, securityOptions?: SecurityOptions): Promise<ExtractedMetadata> {
  try {
    const normalizedUrl = validateUrlBeforeNetwork(url, securityOptions);
    const cacheKey = createMetadataRequestKey(normalizedUrl, securityOptions);
    const requestId = createRequestId(cacheKey);
    
    // Check cache first
    const cachedMetadata = metadataCache.get(cacheKey);
    if (cachedMetadata) {
      return cachedMetadata;
    }

    // Check if there's already an in-flight request for this cache key
    let metadataPromise = inflightRequests.get(cacheKey);

    if (!metadataPromise) {
      // Check if we've reached the maximum number of in-flight requests (DoS protection)
      if (inflightRequests.size >= MAX_INFLIGHT_REQUESTS) {
        throw new PreviewGeneratorError(
          ErrorType.FETCH_ERROR,
          `In-flight requests limit reached (${MAX_INFLIGHT_REQUESTS}). Server is busy, please try again later.`
        );
      }

      // Create AbortController for request cancellation
      const abortController = new AbortController();

      // If no request is in-flight, create one and store it in the map.
      // This ensures that even if multiple requests arrive concurrently,
      // only one will create the promise.
      const originalPromise = extractMetadataInternal(
        normalizedUrl,
        cacheKey,
        securityOptions,
        abortController.signal
      );

      let timedOut = false;

      // Add timeout protection to prevent stuck promises from blocking the map indefinitely
      let timeoutId: NodeJS.Timeout;
      const timeoutPromise = new Promise<ExtractedMetadata>((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true; // Mark that timeout has occurred
          // Cancel the ongoing request to prevent resource waste
          abortController.abort();
          reject(new PreviewGeneratorError(
            ErrorType.FETCH_ERROR,
            `In-flight request timeout after ${INFLIGHT_REQUEST_TIMEOUT}ms (${requestId})`
          ));
        }, INFLIGHT_REQUEST_TIMEOUT);
      });
      
      // Prevent unhandled rejection if timeout occurs before original promise settles
      originalPromise.catch((error) => {
        // Only log the warning if the timeout has already happened.
        // Otherwise, the main promise race will handle the rejection.
        if (timedOut) {
          logger.warn('Original metadata promise rejected after timeout', {
            operation: 'metadata-extraction',
            origin: getSafeUrlOrigin(normalizedUrl),
            requestId,
            error: error instanceof Error ? error : String(error),
          });
        }
      });
      
      // Race the original promise against the timeout.
      // We attach .finally() to the race itself to ensure the timeout is cleared
      // as soon as the race is decided, preventing a memory leak from lingering timers.
      metadataPromise = Promise.race([originalPromise, timeoutPromise]).finally(() => {
        clearTimeout(timeoutId!);
      });
      inflightRequests.set(cacheKey, metadataPromise);

      // The creator of the promise is responsible for cleaning it up from the map
      // once it settles (resolves or rejects).
      metadataPromise.finally(() => {
        try {
          // To avoid race conditions, only delete if the promise in the map is still this one.
          if (inflightRequests.get(cacheKey) === metadataPromise) {
            inflightRequests.delete(cacheKey);
          }
        } catch (cleanupError) {
          // Silently handle cleanup errors to prevent unhandled promise rejections
          logger.warn('Error during in-flight request cleanup', {
            operation: 'metadata-extraction',
            origin: getSafeUrlOrigin(normalizedUrl),
            requestId,
            error: cleanupError instanceof Error ? cleanupError : String(cleanupError),
          });
        }
      }).catch(() => {
        // Prevent unhandled promise rejection warnings
        // The actual error will be handled by the caller
      });
    }

    // Wait for the (either existing or new) request to complete and return its result.
    return metadataPromise;
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    throw new PreviewGeneratorError(
      ErrorType.METADATA_ERROR,
      'Failed to extract metadata',
      createSafeErrorDetails(error)
    );
  }
}

/**
 * Internal metadata extraction function
 * Separated to handle in-flight request management properly
 */
async function extractMetadataInternal(
  url: string,
  cacheKey: string,
  securityOptions?: SecurityOptions,
  abortSignal?: AbortSignal
): Promise<ExtractedMetadata> {
  // DNS validation and the HTTP response share one total request deadline.
  const { data: ogData, finalUrl } = await fetchOpenGraphData(
    url,
    securityOptions,
    abortSignal
  );

  // Parse and normalize metadata
  const metadata = parseMetadata(ogData, finalUrl);

  // Cache the result
  metadataCache.set(cacheKey, metadata);

  return metadata;
}

/** Validate cheap URL syntax and policy before consuming a network permit. */
function validateUrlBeforeNetwork(url: string, securityOptions?: SecurityOptions): string {
  try {
    return validateUrlInput(url, { httpsOnly: securityOptions?.httpsOnly === true });
  } catch (error) {
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    throw new PreviewGeneratorError(
      ErrorType.VALIDATION_ERROR,
      'Invalid URL',
      createSafeErrorDetails(error)
    );
  }
}

/** Perform DNS-backed SSRF validation inside the controlled request deadline. */
async function validateUrlSecurity(
  validatedUrl: string,
  abortSignal: AbortSignal
): Promise<string> {
  try {
    // Enhanced security validation with TOCTOU protection
    const securityValidation = await validateRequestSecurity(validatedUrl, abortSignal);
    if (!securityValidation.allowed) {
      if (securityValidation.failureKind === 'operational') {
        throw new PreviewGeneratorError(
          ErrorType.FETCH_ERROR,
          'Failed to validate URL security'
        );
      }

      throw createSecurityPolicyError(
        'URL blocked by security policy'
      );
    }

    return validatedUrl;
  } catch (error) {
    if (abortSignal.aborted) {
      throw abortSignal.reason ?? error;
    }
    if (error instanceof PreviewGeneratorError) {
      throw error;
    }
    throw new PreviewGeneratorError(
      ErrorType.VALIDATION_ERROR,
      'Invalid URL',
      createSafeErrorDetails(error)
    );
  }
}

/**
 * Fetch Open Graph data using open-graph-scraper
 */
async function fetchOpenGraphData(
  url: string,
  securityOptions?: SecurityOptions,
  abortSignal?: AbortSignal
): Promise<{ data: Record<string, unknown>; finalUrl: string }> {
  const normalizedUrl = validateUrlBeforeNetwork(url, securityOptions);
  const requestTimeout = securityOptions?.timeout || 8000;
  // Create secure axios config with redirect validation and secure agent
  const axiosConfig = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; SocialPreviewBot/1.0)',
      Accept: 'text/html,application/xhtml+xml',
    },
    responseType: 'arraybuffer' as const,
    timeout: requestTimeout,
    maxRedirects: securityOptions?.maxRedirects ?? 3,
    maxContentLength: 1 * 1024 * 1024,
    maxBodyLength: 1 * 1024 * 1024,
    httpAgent: getEnhancedSecureHttpAgent(),
    httpsAgent: getEnhancedSecureHttpsAgent(),
    proxy: false as const,
  };

  // Phase 1: Fetch HTML through secure agent
  let html: string;
  let finalUrl: string;
  try {
    // Loaded on first use, and before the request so that loading does not count against its deadline
    const { default: axios } = await import('axios');
    const fetched = await runControlledNetworkRequest(
      requestTimeout,
      abortSignal,
      async signal => {
        const requestUrl = await validateUrlSecurity(normalizedUrl, signal);
        let responseUrl = requestUrl;
        const response = await axios.get(requestUrl, {
          ...axiosConfig,
          signal,
          beforeRedirect: createRedirectValidator(
            'Redirect',
            securityOptions?.httpsOnly === true,
            redirectUrl => {
              responseUrl = redirectUrl;
            }
          ),
        });
        return { response, finalUrl: responseUrl };
      }
    );

    const { data, headers } = fetched.response;
    const body = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    if (body instanceof Uint8Array) {
      html = decodeHtml(body, headers?.['content-type']);
    } else if (typeof body === 'string') {
      // A custom axios adapter or interceptor may already have decoded the body
      html = body;
    } else {
      throw new Error('Expected HTML response but received neither text nor bytes');
    }

    finalUrl = fetched.finalUrl;
  } catch (fetchError) {
    const validationError = findValidationError(fetchError);
    if (validationError) {
      throw validationError;
    }
    // Network-level failure — no HTML to parse, fail immediately without retry
    const controlMessage = getNetworkControlErrorMessage(fetchError);
    throw new PreviewGeneratorError(
      ErrorType.FETCH_ERROR,
      `Failed to fetch data${controlMessage ? `: ${controlMessage}` : ''}`,
      createSafeErrorDetails(fetchError)
    );
  }

  // Phase 2: Parse OG data from fetched HTML
  // Note: ogs rejects calls with both `html` and `url` — only pass `html`
  try {
    const reducedHtml = await reduceHtml(html);
    const { default: ogs } = await import('open-graph-scraper');
    const { error, result } = await ogs({ html: reducedHtml });

    if (error) {
      throw new Error('Failed to parse Open Graph data');
    }

    // OGS fills missing OG fields from ordinary HTML. Distinguish a declared
    // OG value from that fallback only when it would change a Twitter card.
    if (
      hasCompetingValues(result.ogTitle, result.twitterTitle) ||
      hasCompetingValues(result.ogDescription, result.twitterDescription) ||
      (result.twitterImage && hasCompetingValues(
        resolveHttpUrl(extractImageUrlFromData(result.ogImage), finalUrl),
        resolveHttpUrl(extractImageUrlFromData(result.twitterImage), finalUrl)
      ))
    ) {
      const { result: declared, error: declarationError } = await ogs({
        html: reducedHtml,
        onlyGetOpenGraphInfo: true,
      });
      if (declarationError) throw new Error('Failed to parse Open Graph data');

      return {
        data: {
          ...result,
          htmlTitle: result.ogTitle,
          htmlDescription: result.ogDescription,
          htmlImage: result.ogImage,
          ogTitle: declared.ogTitle,
          ogDescription: declared.ogDescription,
          ogImage: declared.ogImage,
        },
        finalUrl,
      };
    }

    return { data: result, finalUrl };
  } catch (parseError) {
    if (parseError instanceof PreviewGeneratorError) throw parseError;
    throw new PreviewGeneratorError(
      ErrorType.FETCH_ERROR,
      'Failed to parse metadata',
      createSafeErrorDetails(parseError)
    );
  }
}

function hasCompetingValues(left: unknown, right: unknown): boolean {
  return typeof left === 'string' && typeof right === 'string' &&
    left.trim() !== '' && right.trim() !== '' && left !== right;
}

/**
 * Parse and normalize metadata from Open Graph data
 */
function parseMetadata(ogData: Record<string, unknown>, url: string): ExtractedMetadata {
  const urlObj = new URL(url);

  // Extract title (prioritize OG title, then Twitter, then HTML title)
  const title =
    firstCleanText(ogData.ogTitle, ogData.twitterTitle, ogData.htmlTitle, ogData.dcTitle, ogData.title) ||
    urlObj.hostname;

  // Extract description
  const description = firstCleanText(
    ogData.ogDescription,
    ogData.twitterDescription,
    ogData.htmlDescription,
    ogData.dcDescription,
    ogData.description
  );

  // Extract image URL (prioritize OG image, then Twitter image)
  const image =
    resolveHttpUrl(extractImageUrlFromData(ogData.ogImage), url) ??
    resolveHttpUrl(extractImageUrlFromData(ogData.twitterImage), url) ??
    resolveHttpUrl(extractImageUrlFromData(ogData.htmlImage), url);

  // Extract site name
  const siteName =
    firstCleanText(ogData.ogSiteName, ogData.twitterSite, ogData.applicationName) ||
    stripLeadingWww(urlObj.hostname);

  // Extract favicon
  const favicon = resolveHttpUrl(firstString(ogData.favicon), url) || getDefaultFaviconUrl(url);

  // Extract author
  const author = firstCleanText(
    ogData.author,
    ogData.dcCreator,
    ogData.twitterCreator,
    ogData.articleAuthor
  );

  // Extract published date
  const publishedDate = firstCleanText(
    ogData.ogArticlePublishedTime,
    ogData.articlePublishedTime,
    ogData.dcDate,
    ogData.publishedTime
  );

  // Extract locale
  const locale = firstCleanText(ogData.ogLocale, ogData.inLanguage) || 'en_US';

  return normalizeMetadataForRendering({
    title,
    description,
    image,
    siteName,
    favicon,
    author,
    publishedDate,
    url,
    domain: urlObj.hostname,
    locale,
  }, 'scraped');
}

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.find(
      (item): item is string => typeof item === 'string' && item.trim().length > 0
    );
  }
  return undefined;
}

function firstCleanText(...values: unknown[]): string | undefined {
  for (const value of values) {
    const candidates = Array.isArray(value) ? value : [value];
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') {
        continue;
      }
      const cleaned = cleanText(candidate);
      if (cleaned) {
        return cleaned;
      }
    }
  }
  return undefined;
}

/**
 * Clean and normalize text
 */
function cleanText(text: string): string {
  const cleaned = text
    .replace(/[\n\r]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return sanitizeControlChars(truncateText(cleaned, MAX_TEXT_LENGTH));
}

/**
 * Fetch image from URL and return as buffer with size and type validation
 * @param imageUrl - URL of the image to fetch
 * @param securityOptions - Security configuration options
 * @param abortSignal - Optional abort signal for request cancellation
 * @returns Image buffer
 */
export async function fetchImage(imageUrl: string, securityOptions?: SecurityOptions, abortSignal?: AbortSignal): Promise<Buffer> {
  try {
    const normalizedUrl = validateUrlBeforeNetwork(imageUrl, securityOptions);

    // Check SVG allowance
    const allowedMimeTypes = securityOptions?.allowSvg
      ? new Set([...BASE_ALLOWED_MIME_TYPES, 'image/svg+xml'])
      : BASE_ALLOWED_MIME_TYPES;

    const requestTimeout = securityOptions?.timeout || 12000;
    const { default: axios } = await import('axios'); // Before the deadline starts
    const response = await runControlledNetworkRequest(
      requestTimeout,
      abortSignal,
      async signal => {
        const validatedUrl = await validateUrlSecurity(normalizedUrl, signal);
        return axios.get(validatedUrl, {
          responseType: 'arraybuffer',
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; SocialPreviewBot/1.0)',
          },
          timeout: requestTimeout, // Socket inactivity timeout; the wrapper also enforces a total deadline.
          maxRedirects: securityOptions?.maxRedirects ?? 3, // Configurable redirects
          maxContentLength: MAX_IMAGE_SIZE,
          maxBodyLength: MAX_IMAGE_SIZE,
          httpAgent: getEnhancedSecureHttpAgent(),
          httpsAgent: getEnhancedSecureHttpsAgent(),
          proxy: false,
          signal,
          beforeRedirect: createRedirectValidator(
            'Image redirect',
            securityOptions?.httpsOnly === true
          ),
        });
      }
    );

    // Check content-type header if available (extract base MIME type, ignoring charset etc.)
    const contentTypeHeader = response.headers?.['content-type'];
    let rawContentType: string | undefined;
    if (Array.isArray(contentTypeHeader)) {
      rawContentType = contentTypeHeader[0]?.toLowerCase();
    } else if (typeof contentTypeHeader === 'string') {
      rawContentType = contentTypeHeader.toLowerCase();
    }
    const contentType = rawContentType?.split(';')[0]?.trim();
    if (contentType && !allowedMimeTypes.has(contentType)) {
      const allowed = Array.from(allowedMimeTypes).map(t => t.replace('image/', '')).join(', ');
      throw new Error(
        `Unsupported image type: ${contentType}. Allowed types: ${allowed}.`
      );
    }

    // Convert to Buffer efficiently without unnecessary copying
    const imageBuffer = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);

    // Check actual content length
    const contentLength = imageBuffer.length;
    if (contentLength > MAX_IMAGE_SIZE) {
      throw new Error(
        `Image too large: ${contentLength} bytes. Maximum allowed: ${MAX_IMAGE_SIZE} bytes.`
      );
    }

    // Validate image for security (pixel bombs, malformed files, etc.).
    // SVG validation returns DOMPurify-cleaned bytes; raster bytes remain unchanged.
    const validatedImageBuffer = await validateImageBuffer(imageBuffer, securityOptions?.allowSvg);

    return validatedImageBuffer;
  } catch (error) {
    const validationError = findValidationError(error);
    if (validationError) {
      throw validationError;
    }

    const controlMessage = abortSignal?.aborted
      ? 'Network request aborted'
      : getNetworkControlErrorMessage(error);
    throw new PreviewGeneratorError(
      ErrorType.IMAGE_ERROR,
      `Failed to fetch image${controlMessage ? `: ${controlMessage}` : ''}`,
      createSafeErrorDetails(error)
    );
  }
}

/**
 * Validate metadata to ensure required fields are present
 */
export function validateMetadata(metadata: ExtractedMetadata): boolean {
  return !!(metadata.title && metadata.title.length > 0);
}

/**
 * Apply fallback values to incomplete metadata
 */
export function applyFallbacks(
  metadata: Partial<ExtractedMetadata>,
  url: string
): ExtractedMetadata {
  const urlObj = new URL(url);

  return {
    title: metadata.title || urlObj.hostname,
    description: metadata.description,
    image: metadata.image,
    siteName: metadata.siteName || stripLeadingWww(urlObj.hostname),
    favicon: metadata.favicon || getDefaultFaviconUrl(url),
    author: metadata.author,
    publishedDate: metadata.publishedDate,
    url: metadata.url || url,
    domain: metadata.domain || urlObj.hostname,
    locale: metadata.locale || 'en_US',
  };
}
