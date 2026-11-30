export const graphemeSegmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' });

export function estimateGraphemeWidth(
  grapheme: string,
  fontSize: number,
  fallbackLetterWidth = fontSize
): number {
  if (/^\s$/u.test(grapheme)) {
    return fontSize * 0.32;
  }

  if (
    /\p{Extended_Pictographic}/u.test(grapheme) ||
    /\p{Regional_Indicator}/u.test(grapheme) ||
    /\u20E3/u.test(grapheme) ||
    /[\u3000-\u303F\u3200-\u33FF\uFE10-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/u.test(grapheme) ||
    /\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(grapheme) ||
    /\p{Script=Bopomofo}|\p{Script=Yi}|\p{Script=Tangut}|\p{Script=Nushu}|\p{Script=Khitan_Small_Script}/u.test(grapheme)
  ) {
    return fontSize;
  }

  const decomposedBase = grapheme.normalize('NFD').replace(/\p{M}/gu, '');

  if (/^[MW]$/u.test(decomposedBase)) {
    return fontSize;
  }

  if (/^[A-Z]$/u.test(decomposedBase)) {
    return fontSize * 0.7;
  }

  if (/^[0-9]$/u.test(decomposedBase)) {
    return fontSize * 0.62;
  }

  if (/^[mw]$/u.test(decomposedBase)) {
    return fontSize * 0.85;
  }

  if (/^[il]$/u.test(decomposedBase)) {
    return fontSize * 0.25;
  }

  if (/^[fjrt]$/u.test(decomposedBase)) {
    return fontSize * 0.4;
  }

  if (/^[a-z]$/u.test(decomposedBase)) {
    return fontSize * 0.53;
  }

  if (/\p{Lu}/u.test(decomposedBase)) {
    return Math.max(fontSize * 0.7, fallbackLetterWidth);
  }

  if (/\p{L}/u.test(grapheme)) {
    return fallbackLetterWidth;
  }

  if (/^[—…]$/u.test(grapheme) || /[\p{N}\p{M}]/u.test(grapheme)) {
    return fontSize;
  }

  if (/^[.,:;'"`!]$/u.test(grapheme)) {
    return fontSize * 0.23;
  }

  if (/^[?\-_/\\|()[\]{}<>]$/u.test(grapheme)) {
    return fontSize * 0.55;
  }

  if (/^[@%#&]$/u.test(grapheme)) {
    return fontSize * 0.9;
  }

  if (/^[*+=$^~]$/u.test(grapheme)) {
    return fontSize * 0.7;
  }

  if (/^[\p{P}\p{S}]$/u.test(grapheme)) {
    return fontSize;
  }

  return fontSize;
}
