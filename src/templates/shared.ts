import { estimateGraphemeWidth, graphemeSegmenter } from '../utils/text-width';

/** Space kept free beside a shortened label. */
const LABEL_EDGE_MARGIN = 20;

/**
 * Shorten a one-line label, such as a site name, that is wider than the visible space for it.
 * Text beyond the canvas is invisible, but laying it out can block a render for many seconds.
 */
export function fitLabel(
  text: string | undefined,
  visibleWidth: number,
  fontSize: number,
  letterSpacingEm = 0
): string {
  const label = (text ?? '').replace(/\s+/gu, ' ').trim();
  const ellipsis = '...';
  const widthOf = (grapheme: string): number =>
    estimateGraphemeWidth(grapheme, fontSize) + fontSize * letterSpacingEm;
  const shortenedWidth = visibleWidth - LABEL_EDGE_MARGIN - ellipsis.length * widthOf('.');
  let width = 0;
  let shortenedEnd = 0;

  for (const { segment, index } of graphemeSegmenter.segment(label)) {
    width += widthOf(segment);
    if (width > visibleWidth) return label.slice(0, shortenedEnd).trimEnd() + ellipsis;
    if (width <= shortenedWidth) shortenedEnd = index + segment.length;
  }
  return label;
}

export interface CenteredTitleDescriptionLayout {
  contentStartY: number;
  titleStartY: number;
  descStartY: number;
  titleHeight: number;
  descHeight: number;
  totalContentHeight: number;
  gap: number;
}

export function measureTextBlockHeight(lineCount: number, fontSize: number, lineHeight: number): number {
  return lineCount * fontSize * lineHeight;
}

export function layoutCenteredTitleDescription(params: {
  height: number;
  titleLineCount: number;
  titleFontSize: number;
  titleLineHeight: number;
  descLineCount: number;
  descFontSize: number;
  descLineHeight: number;
  gap: number;
}): CenteredTitleDescriptionLayout {
  const titleHeight = measureTextBlockHeight(
    params.titleLineCount,
    params.titleFontSize,
    params.titleLineHeight
  );
  const descHeight =
    params.descLineCount > 0
      ? measureTextBlockHeight(params.descLineCount, params.descFontSize, params.descLineHeight)
      : 0;
  const appliedGap = params.descLineCount > 0 ? params.gap : 0;

  const totalContentHeight = titleHeight + appliedGap + descHeight;
  const contentStartY = (params.height - totalContentHeight) / 2;

  return {
    contentStartY,
    titleStartY: contentStartY + params.titleFontSize,
    descStartY: contentStartY + titleHeight + appliedGap + params.descFontSize,
    titleHeight,
    descHeight,
    totalContentHeight,
    gap: appliedGap,
  };
}

/**
 * Drop shadow for a block of <text> lines, bounded to the block. A CSS drop-shadow()
 * makes librsvg filter the whole canvas once per line instead.
 * The region clips the glyphs too, so its margins leave room for swashes and tall scripts.
 */
export function createTextShadowFilter(params: {
  id: string;
  canvasWidth: number;
  firstBaselineY: number;
  lineCount: number;
  fontSize: number;
  lineHeight: number;
  dy: number;
  stdDeviation: number;
  color: string;
}): string {
  const { fontSize, dy, stdDeviation } = params;
  const lastBaselineY = params.firstBaselineY + (params.lineCount - 1) * fontSize * params.lineHeight;
  const blurExtent = stdDeviation * 3;
  const top = params.firstBaselineY - fontSize * 3 - blurExtent;
  const bottom = lastBaselineY + fontSize * 2.5 + blurExtent + dy;

  return `
        <filter id="${params.id}" filterUnits="userSpaceOnUse" x="0" y="${top}" width="${params.canvasWidth}" height="${bottom - top}" color-interpolation-filters="sRGB">
          <feDropShadow dx="0" dy="${dy}" stdDeviation="${stdDeviation}" flood-color="${params.color}"/>
        </filter>`;
}

/**
 * Region attributes for a <filter> on one box. A blur reaches 3 x stdDeviation past the box,
 * plus any shadow offset. The margin never exceeds half the box, so a tiny box gets no
 * outsized halo.
 */
export function createBoxFilterRegion(
  box: { x: number; y: number; width: number; height: number },
  margin: number
): string {
  const marginX = Math.min(margin, box.width / 2);
  const marginY = Math.min(margin, box.height / 2);

  return `filterUnits="userSpaceOnUse" x="${box.x - marginX}" y="${box.y - marginY}" width="${box.width + marginX * 2}" height="${box.height + marginY * 2}" color-interpolation-filters="sRGB"`;
}

export function createSvgStyleCdata(css: string): string {
  return `
    <style type="text/css">
      <![CDATA[
      ${css.trim()}
      ]]>
    </style>
  `;
}
