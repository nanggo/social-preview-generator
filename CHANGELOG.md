# Changelog

## 0.7.0

### Breaking changes

- Require Node.js 22.19.0 or later on the 22.x line. Node.js 24 and newer remain supported.

### Security

- Read metadata directly with parse5 to remove the vulnerable domutils dependency brought in by open-graph-scraper and Cheerio.
- Reject overly complex HTML with `FETCH_ERROR` and enforce the SVG allowlist when remote SVGs are enabled.

### Fixes

- Decode non-UTF-8 pages using byte order marks, HTTP headers and HTML charset declarations.
- Keep populated metadata when duplicate tags are empty and try other image candidates when a URL is unusable.
- Wrap Japanese and Chinese text across lines.

### Performance

- Share work for identical concurrent previews when caching is enabled.
- Load HTML and SVG parsers on first use and limit shadow filters to the affected area.

## 0.6.2

### Fixes

- Fill the last available line before adding an ellipsis and account for wide glyphs when wrapping preview text.
- Prefer explicit Open Graph fields, then Twitter Card fields, then HTML fallbacks when selecting the title, description, and cover image.
- Apply EXIF orientation before cropping background photos so portrait photos appear upright.

### Dependencies

- Update the minimum supported versions of Axios, DOMPurify, file-type, open-graph-scraper, and Sharp within their existing major versions.

## 0.6.1

### Security

- Require `dompurify` `^3.4.16` so installs cannot resolve 3.4.13–3.4.15, which
  GHSA-p98j-92pf-mc4p covers.

## 0.6.0

### Breaking changes

- `FontConfig` is now `{ family: string }`. The `fonts[].path`, `fonts[].weight`, and
  `fonts[].style` options, which were never applied, are removed from the types and rejected
  at runtime. Register font files with `setupFonts` instead.
- `fonts[].family` is validated: letters, digits, spaces, `.`, `_`, and `-`, up to 128
  characters, at most 16 entries.

### Features

- Add `setupFonts(files, options?)` to register caller-supplied TTF/OTF files once at process
  startup, so text renders on Linux hosts without fonts for the language (for example Korean
  on slim Docker images). The files are registered under one family that later previews use
  by default. No fonts are bundled.
- Reject a `setupFonts` call made after text rendering has started, or one that cannot be
  verified, instead of producing images with missing glyphs.
- Apply the `fonts` option: its family names are placed before the built-in font stack in
  every template, the default overlay, and the fallback image. It selects names only and
  never loads font files.
- On platforms other than Linux, `setupFonts` validates its input, logs a warning, and leaves
  host font resolution in place.

### Tests

- Add a Linux CI job that checks font setup on Debian and Alpine, with and without system
  fonts, against an independent reference render.

## 0.5.3

### Security

- Retain only validated image dimensions, format, and density in the image-analysis cache;
  discard expanded XMP, EXIF, ICC, comments, and other embedded metadata after validation.
- Do not cache images rejected by dimension or density validation, and preserve cache-hit
  diagnostics for accepted images.

### Fixes

- Apply background `imageProcessing.contrast` and `imageProcessing.blur` options, including
  consistent middle gray for 16-bit inputs and explicit zero-blur overrides.
- Materialize contrast-adjusted backgrounds before SVG composition so text and logos retain
  their original colours. Propagate native processing timeouts without retrying.
- Reject blur radii between zero and 0.3 before fetching; supported values are zero or 0.3–100.
- Document that the legacy `fonts` option is not applied by built-in or default overlays.

### Examples

- Keep queued Redis concurrency permits until handlers finish; handle promotion, timeout,
  duplicate release, and promoted-permit expiry atomically.
- Link examples to the current package, use native UUID generation and current width/height
  options, and report actual generated dimensions and format.
- Add a locked example dependency set with patched `qs`, HTTP regression tests, and actual
  Redis Lua lifecycle tests in CI. Redis is opt-in and configured failures reject requests.

## 0.5.0

### Security

- Pin every GitHub Action to an immutable commit and enforce the policy in CI.
- Reject URL userinfo, control characters, oversized canonical URLs, unsafe redirects, and
  private/reserved IP literals before socket creation.
- Replace raw metadata/in-flight URL keys with process-local opaque identifiers and remove raw
  URLs and transport errors from diagnostics.
- Validate caller metadata and custom templates before render admission, while preserving
  arbitrary trusted `overlayGenerator` callbacks behind a 1 MiB SVG output limit.
- Add 64 MiB preview-cache and 16 MiB SVG-cache retained-byte budgets.
- Resolve DOMPurify and Undici advisories; release verification requires a clean production audit.

### Observable changes

- URLs containing `username:password@host` now fail with `VALIDATION_ERROR`.
- Malformed or excessive metadata/template values now fail with `VALIDATION_ERROR`.
- `getInflightRequestStats().keys` now returns opaque process-local request IDs.
- Preview buffers larger than 16 MiB are returned but not retained in memory cache.
