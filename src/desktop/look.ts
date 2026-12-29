import { hexToRgb, isLightColor } from '@shared/colorUtils';
import type { FilamentFinish, FilamentSpec } from '@shared/types';

/** 一款耗材的完整外观，3D 与 2D 料卷共用 */
export interface Look {
  hex: string;
  secondaryHex?: string;
  thirdHex?: string;
  finish?: FilamentFinish;
  /** 多色时：true = 沿长度渐变（一圈圈变色），false = 同轴拼色（随角度变色） */
  gradient?: boolean;
  /** 斑点 / 亮片 / 木纹的颜色与密度（0-1） */
  speck?: string;
  amount?: number;
}

/** 带有可调纹理的质感，以及纹理的叫法 */
export const SPECK_LABEL: Partial<Record<FilamentFinish, string>> = {
  marble: '斑点',
  sparkle: '亮片',
  wood: '木纹',
};

export const DEFAULT_AMOUNT = 0.5;

export function defaultSpeck(finish: FilamentFinish | undefined, hex: string): string {
  if (finish === 'sparkle') return '#FFFFFF';
  if (finish === 'wood') {
    const { r, g, b } = hexToRgb(hex);
    const k = isLightColor(hex) ? 0.62 : 0.45;
    return `#${[r, g, b]
      .map((v) =>
        Math.round(v * k)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`.toUpperCase();
  }
  // 大理石：浅底深斑，深底浅斑
  return isLightColor(hex) ? '#4A4642' : '#E4DFD8';
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export function lookOf(spec: Pick<FilamentSpec, 'colorHex' | 'secondaryHex' | 'finish' | 'extra'>): Look {
  const x = spec.extra ?? {};
  return {
    hex: spec.colorHex,
    secondaryHex: spec.secondaryHex || undefined,
    thirdHex: spec.secondaryHex ? text(x.thirdHex) : undefined,
    finish: spec.finish,
    gradient: x.colorMix ? x.colorMix === 'gradient' : x.colorType === '渐变色',
    speck: text(x.speckHex) ?? defaultSpeck(spec.finish, spec.colorHex),
    amount: typeof x.speckAmount === 'number' ? x.speckAmount : DEFAULT_AMOUNT,
  };
}

/** 把界面上的外观写回 spec.extra，保留其他已有字段 */
export function lookToExtra(
  look: Look,
  prev: FilamentSpec['extra'] = {},
): NonNullable<FilamentSpec['extra']> {
  const { thirdHex: _t, colorMix: _m, speckHex: _s, speckAmount: _a, ...rest } = prev;
  return {
    ...rest,
    ...(look.secondaryHex ? { colorMix: look.gradient ? 'gradient' : 'coextruded' } : {}),
    ...(look.secondaryHex && look.thirdHex ? { thirdHex: look.thirdHex } : {}),
    ...(look.finish && SPECK_LABEL[look.finish] && look.speck
      ? { speckHex: look.speck, speckAmount: look.amount ?? DEFAULT_AMOUNT }
      : {}),
  };
}
