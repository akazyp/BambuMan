import type { ColorFamily } from './types';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Lab {
  l: number;
  a: number;
  b: number;
}

export function normalizeHex(hex: string): string {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return (
      '#' +
      cleaned
        .split('')
        .map((c) => c + c)
        .join('')
        .toUpperCase()
    );
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return '#' + cleaned.toUpperCase();
  }
  return '#888888';
}

export function isValidHex(hex: string): boolean {
  return /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex.trim());
}

export function hexToRgb(hex: string): Rgb {
  const normalized = normalizeHex(hex).slice(1);
  return {
    r: parseInt(normalized.slice(0, 2), 16),
    g: parseInt(normalized.slice(2, 4), 16),
    b: parseInt(normalized.slice(4, 6), 16),
  };
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function rgbToLab(r: number, g: number, b: number): Lab {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  // sRGB D65 to XYZ
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175) / 1.0;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return {
    l: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

export function colorDistanceLab(hexA: string, hexB: string): number {
  const rgbA = hexToRgb(hexA);
  const rgbB = hexToRgb(hexB);
  const labA = rgbToLab(rgbA.r, rgbA.g, rgbA.b);
  const labB = rgbToLab(rgbB.r, rgbB.g, rgbB.b);

  const dl = labA.l - labB.l;
  const da = labA.a - labB.a;
  const db = labA.b - labB.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

// ΔE 可以超过 100，直接显示距离，避免不同的远色都被截断成同一个百分比。
export const colorDistanceLabel = (distance: number): string => '色差 ' + distance.toFixed(1);
export const colorDistanceHint = '屏幕色差 ΔE76 越小越接近。材质、光泽和批次会影响实物，请以打样为准。';
// 兼容原有相对评分接口和大色差提醒边界，不作为实物合格标准。
const relativeScore = (distance: number) => Math.max(0, Math.min(100, Math.round(100 - distance)));
export const colorSimilarityPct = (hexA: string, hexB: string): number =>
  relativeScore(colorDistanceLab(hexA, hexB));
export const largeColorDifference = (distance: number): boolean => relativeScore(distance) < 60;

export function isLightColor(hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62;
}

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (delta !== 0) {
    s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    switch (max) {
      case rn:
        h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
        break;
      case gn:
        h = ((bn - rn) / delta + 2) * 60;
        break;
      default:
        h = ((rn - gn) / delta + 4) * 60;
        break;
    }
  }

  return { h, s: s * 100, l: l * 100 };
}

export function getColorFamily(hex: string): ColorFamily {
  const { r, g, b } = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(r, g, b);

  // Neutral colors: whites, grays, blacks
  if (s < 12 || l < 11 || (l > 92 && s < 28)) {
    return '白/灰/黑';
  }

  // Browns / warm earth / muted gold
  if (h >= 16 && h <= 46 && l < 48 && s < 78) {
    return '棕/金';
  }
  if (h >= 38 && h <= 52 && s >= 45 && l >= 48 && l <= 64) {
    return '棕/金';
  }

  if (h >= 325 || h < 16) return '红/粉';
  if (h >= 16 && h < 66) return '橙/黄';
  if (h >= 66 && h < 185) return '绿/青';
  return '蓝/紫';
}

export const COLOR_FAMILIES: Array<{ label: ColorFamily; dotHex: string }> = [
  { label: '白/灰/黑', dotHex: '#9CA3AF' },
  { label: '红/粉', dotHex: '#EF4444' },
  { label: '橙/黄', dotHex: '#F59E0B' },
  { label: '绿/青', dotHex: '#10B981' },
  { label: '蓝/紫', dotHex: '#3B82F6' },
  { label: '棕/金', dotHex: '#B45309' },
];
