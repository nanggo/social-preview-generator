/**
 * Modern Template
 * A contemporary design with gradient overlays and clean typography
 */

import { TemplateConfig, PreviewOptions, ExtractedMetadata } from '../types';
import { escapeXml, adjustBrightness, wrapText } from '../utils';
import { validateColor } from '../utils/validators';
import { SYSTEM_FONT_STACK, buildFontStack } from '../constants/fonts';
import {
  createBoxFilterRegion,
  createSvgStyleCdata,
  createTextShadowFilter,
  fitLabel,
  layoutCenteredTitleDescription,
} from './shared';

/**
 * Modern template configuration
 */
export const modernTemplate: TemplateConfig = {
  name: 'modern',
  layout: {
    padding: 80,
    titlePosition: 'center',
    descriptionPosition: 'below-title',
    imagePosition: 'background',
    logoPosition: 'bottom-left',
  },
  typography: {
    title: {
      fontSize: 56,
      fontWeight: '700',
      lineHeight: 1.2,
      maxLines: 2,
    },
    description: {
      fontSize: 28,
      fontWeight: '400',
      lineHeight: 1.4,
      maxLines: 2,
    },
    siteName: {
      fontSize: 22,
      fontWeight: '600',
    },
  },
  effects: {
    gradient: {
      type: 'linear',
      colors: ['rgba(0,0,0,0.7)', 'rgba(0,0,0,0.3)'],
      direction: '180deg',
      opacity: 1,
    },
    blur: {
      radius: 3,
      areas: 'background',
    },
    shadow: {
      text: true,
      box: false,
    },
    borderRadius: 0,
  },
  imageProcessing: {
    brightness: 0.7,
    requiresTransparentCanvas: false,
  },
  overlayGenerator: generateModernOverlay,
};

/**
 * Generate modern template SVG overlay
 */
export function generateModernOverlay(
  metadata: ExtractedMetadata,
  width: number,
  height: number,
  options: PreviewOptions = {},
  template: TemplateConfig = modernTemplate
): string {
  const sansFontStack = buildFontStack(options.fonts, SYSTEM_FONT_STACK);
  const padding = template.layout.padding;
  const textColor = validateColor(options.colors?.text || '#ffffff');
  const accentColor = validateColor(options.colors?.accent || '#4a9eff');
  const overlayColor = validateColor(options.colors?.overlay || 'rgba(0,0,0,0.5)');

  // Typography settings
  const titleFontSize = template.typography.title.fontSize;
  const titleLineHeight = template.typography.title.lineHeight || 1.2;
  const descFontSize = template.typography.description?.fontSize || 28;
  const descLineHeight = template.typography.description?.lineHeight || 1.4;
  const siteNameFontSize = template.typography.siteName?.fontSize || 22;

  // Calculate text wrapping
  const maxTitleWidth = width - padding * 2;
  const titleLines = wrapText(
    metadata.title,
    maxTitleWidth,
    titleFontSize,
    template.typography.title.maxLines || 2,
    'inter'
  );
  const descLines = metadata.description
    ? wrapText(
        metadata.description,
        maxTitleWidth,
        descFontSize,
        template.typography.description?.maxLines || 2,
        'inter'
      )
    : [];

  const labelWidth = width - padding;
  const siteName = fitLabel(metadata.siteName?.toUpperCase(), labelWidth, siteNameFontSize, 0.05);
  const domain = fitLabel(metadata.domain, labelWidth, 18);

  const TITLE_DESCRIPTION_GAP = 30;
  const layout = layoutCenteredTitleDescription({
    height,
    titleLineCount: titleLines.length,
    titleFontSize,
    titleLineHeight,
    descLineCount: descLines.length,
    descFontSize,
    descLineHeight,
    gap: TITLE_DESCRIPTION_GAP,
  });

  const contentStartY = layout.contentStartY;
  const titleY = layout.titleStartY;
  const descY = layout.descStartY;
  const totalContentHeight = layout.totalContentHeight;
  const contentBox = {
    x: padding - 20,
    y: contentStartY - 20,
    width: width - padding * 2 + 40,
    height: totalContentHeight + 40,
  };

  return `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        ${createSvgStyleCdata(`
          .title { 
            font-family: ${sansFontStack}; 
            font-size: ${titleFontSize}px; 
            font-weight: 800; 
            fill: ${textColor};
            filter: url(#titleShadow);
            letter-spacing: -0.02em;
          }
          .description { 
            font-family: ${sansFontStack}; 
            font-size: ${descFontSize}px; 
            font-weight: 400; 
            fill: ${textColor};
            opacity: 0.95;
            filter: url(#descriptionShadow);
            letter-spacing: -0.01em;
          }
          .siteName { 
            font-family: ${sansFontStack}; 
            font-size: ${siteNameFontSize}px; 
            font-weight: 600; 
            fill: ${textColor};
            opacity: 0.8;
            letter-spacing: 0.05em;
            text-transform: uppercase;
          }
          .domain {
            font-family: ${sansFontStack}; 
            font-size: 18px; 
            font-weight: 500; 
            fill: ${textColor};
            opacity: 0.6;
          }
        `)}
        
        <!-- Gradient overlays -->
        <linearGradient id="bgOverlay" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" style="stop-color:${overlayColor};stop-opacity:1" />
          <stop offset="50%" style="stop-color:${overlayColor};stop-opacity:0.7" />
          <stop offset="100%" style="stop-color:${overlayColor};stop-opacity:0.3" />
        </linearGradient>
        
        <linearGradient id="accentGradient" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" style="stop-color:${accentColor};stop-opacity:1" />
          <stop offset="100%" style="stop-color:${adjustBrightness(accentColor, 20)};stop-opacity:1" />
        </linearGradient>
        
        <!-- Blur filter for background -->
        <filter id="blur" ${createBoxFilterRegion(contentBox, 3 * 3)}>
          <feGaussianBlur in="SourceGraphic" stdDeviation="3" />
        </filter>

        <!-- Text shadows -->
        ${createTextShadowFilter({
          id: 'titleShadow',
          canvasWidth: width,
          firstBaselineY: titleY,
          lineCount: titleLines.length,
          fontSize: titleFontSize,
          lineHeight: titleLineHeight,
          dy: 4,
          stdDeviation: 6,
          color: 'rgba(0,0,0,0.4)',
        })}
        ${createTextShadowFilter({
          id: 'descriptionShadow',
          canvasWidth: width,
          firstBaselineY: descY,
          lineCount: descLines.length,
          fontSize: descFontSize,
          lineHeight: descLineHeight,
          dy: 2,
          stdDeviation: 4,
          color: 'rgba(0,0,0,0.3)',
        })}
      </defs>
      
      <!-- Background overlay -->
      ${
        metadata.image
          ? `
        <rect width="${width}" height="${height}" fill="url(#bgOverlay)"/>
      `
          : ''
      }
      
      <!-- Top accent bar -->
      <rect x="0" y="0" width="${width}" height="4" fill="url(#accentGradient)"/>
      
      <!-- Content container with subtle background -->
      <rect 
        x="${contentBox.x}"
        y="${contentBox.y}"
        width="${contentBox.width}"
        height="${contentBox.height}"
        fill="rgba(0,0,0,0.2)" 
        rx="8"
        filter="url(#blur)"
      />
      
      <!-- Title -->
      ${titleLines
        .map(
          (line, index) => `
        <text 
          x="${width / 2}" 
          y="${titleY + index * titleFontSize * titleLineHeight}" 
          class="title"
          text-anchor="middle"
        >
          ${escapeXml(line)}
        </text>
      `
        )
        .join('')}
      
      <!-- Description -->
      ${
        descLines.length > 0
          ? descLines
              .map(
                (line, index) => `
        <text 
          x="${width / 2}" 
          y="${descY + index * descFontSize * descLineHeight}" 
          class="description"
          text-anchor="middle"
        >
          ${escapeXml(line)}
        </text>
      `
              )
              .join('')
          : ''
      }
      
      <!-- Bottom section -->
      <g transform="translate(${padding}, ${height - padding})">
        <!-- Site name -->
        ${
          siteName
            ? `
          <text x="0" y="-30" class="siteName">
            ${escapeXml(siteName)}
          </text>
        `
            : ''
        }
        
        <!-- Domain -->
        ${
          domain
            ? `
          <text x="0" y="-8" class="domain">
            ${escapeXml(domain)}
          </text>
        `
            : ''
        }
        
        <!-- Decorative accent line -->
        <rect x="0" y="-50" width="60" height="3" fill="${accentColor}" rx="1.5"/>
      </g>
      
      <!-- Right corner accent -->
      <g transform="translate(${width - padding}, ${padding})">
        <circle cx="0" cy="0" r="3" fill="${accentColor}" opacity="0.8"/>
        <circle cx="12" cy="0" r="3" fill="${accentColor}" opacity="0.6"/>
        <circle cx="24" cy="0" r="3" fill="${accentColor}" opacity="0.4"/>
      </g>
    </svg>
  `;
}
