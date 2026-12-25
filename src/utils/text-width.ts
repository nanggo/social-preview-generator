export const graphemeSegmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' });

// Kana marks such as "ー" and the CJK/fullwidth punctuation have no script of their own, so they
// are listed. Script_Extensions would also match "·", which Korean text uses between words.
export const CJK_LINE_BREAK =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\u3001-\u303F\u309B\u309C\u30A0\u30FB\u30FC\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\uFF70]/u;
export const HANGUL = /^\p{Script=Hangul}/u;
export const PROHIBITED_LINE_START =
  /^[\u0021\u0029\u002C\u002E\u003A\u003B\u003F\u005D\u007D\u3001\u3002\uFF0C\uFF0E\u30FB\uFF1A\uFF1B\uFF1F\uFF01\u309B\u309C\u30FD\u30FE\u309D\u309E\u3005\u303B\u30FC\u2010\u2013\u2019\u201D\u2025\u2026\u203C\u2047-\u2049\u3009\u300B\u300D\u300F\u3011\u3015\u3017\u3019\u301B\u301E\u301F\uFF09\uFF3D\uFF5D\uFF60\uFF61\uFF63\uFF64\uFF67-\uFF70\u00BB\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308E\u30A1\u30A3\u30A5\u30A7\u30A9\u30C3\u30E3\u30E5\u30E7\u30EE\u30F5\u30F6]/u;
export const PROHIBITED_LINE_END =
  /^[\u3008\u300A\u300C\u300E\u3010\u3014\u3016\u3018\u301A\u301D\uFF08\uFF3B\uFF5B\uFF5F\uFF62\u00AB\u0028\u005B\u007B\u2018\u201C]/u;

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
    /[\u3000-\u303F\u30FC\u3200-\u33FF\uFE10-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/u.test(grapheme) ||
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
