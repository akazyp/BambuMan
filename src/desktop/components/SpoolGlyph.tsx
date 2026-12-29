import React, { useId, useMemo } from 'react';
import type { FilamentFinish, SpoolFormat } from '@shared/types';
import { isDarkHex } from '../labels';
import { DEFAULT_AMOUNT, SPECK_LABEL, defaultSpeck, type Look } from '../look';

const R_CORE = 19;
const R_FULL = 45;

const GLOSS: Partial<Record<FilamentFinish, number>> = {
  matte: 0.08,
  wood: 0.06,
  marble: 0.1,
  cf: 0.14,
  gf: 0.14,
  silk: 0.6,
  metallic: 0.55,
};

// 固定的伪随机点位：同一款料每次画出来都一样
const DOTS = Array.from({ length: 150 }, (_, i) => {
  const h = (k: number) => {
    const v = Math.sin((i + 1) * k) * 43758.5453;
    return v - Math.floor(v);
  };
  const r = Math.sqrt(R_CORE ** 2 + h(12.9898) * (R_FULL ** 2 - R_CORE ** 2));
  const a = h(78.233) * Math.PI * 2;
  return { x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a), r, size: 0.5 + h(37.719) * 1.5, a: h(93.989) };
});

interface SpoolGlyphProps extends Look {
  /** 剩余比例 0-1，决定绕线厚度 */
  fill?: number;
  format?: SpoolFormat;
  size?: number;
  className?: string;
}

/** 正面视角的料卷：绕线厚度 = 余量，有无法兰盘 = 带料盘 / 补充装 */
export const SpoolGlyph: React.FC<SpoolGlyphProps> = ({
  hex,
  secondaryHex,
  thirdHex,
  finish,
  gradient,
  speck,
  amount = DEFAULT_AMOUNT,
  fill = 1,
  format = 'spool',
  size = 40,
  className = '',
}) => {
  const id = useId();
  const f = Math.max(0, Math.min(1, fill));
  // 余量是体积，按面积换算半径才符合真实料卷的样子
  const outer = Math.sqrt(R_CORE ** 2 + f * (R_FULL ** 2 - R_CORE ** 2));
  const refill = format === 'refill';
  const dark = isDarkHex(hex);
  const textured = finish !== undefined && SPECK_LABEL[finish] !== undefined && size >= 28;
  const speckHex = speck ?? defaultSpeck(finish, hex);

  const texture = useMemo(() => {
    if (!textured) return null;
    if (finish === 'wood') {
      const n = Math.round(5 + amount * 14);
      return DOTS.slice(0, n)
        .filter((d) => d.r < outer - 1)
        .map((d, i) => {
          const len = 2 * Math.PI * d.r;
          return (
            <circle
              key={i}
              cx="50"
              cy="50"
              r={d.r}
              fill="none"
              stroke={speckHex}
              strokeWidth={0.6 + d.size * 0.6}
              strokeOpacity={0.35 + d.a * 0.45}
              strokeDasharray={`${len * (0.12 + d.a * 0.35)} ${len}`}
              transform={`rotate(${d.a * 720} 50 50)`}
            />
          );
        });
    }
    const n = Math.round(14 + amount * 130);
    const k = finish === 'sparkle' ? 0.45 : 1;
    return DOTS.slice(0, n)
      .filter((d) => d.r < outer - d.size)
      .map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={d.size * k} fill={speckHex} fillOpacity={0.55 + d.a * 0.45} />
      ));
  }, [textured, finish, amount, outer, speckHex]);

  const stops = [hex, secondaryHex, thirdHex].filter(Boolean) as string[];

  return (
    <span className={`spool ${className}`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" aria-hidden>
        {secondaryHex &&
          (gradient ? (
            // 渐变料绕起来是一圈圈的色环
            <radialGradient id={id} gradientUnits="userSpaceOnUse" cx="50" cy="50" r={R_FULL}>
              {[...stops, hex].map((c, i, all) => (
                <stop
                  key={i}
                  offset={R_CORE / R_FULL + (i / (all.length - 1)) * (1 - R_CORE / R_FULL)}
                  stopColor={c}
                />
              ))}
            </radialGradient>
          ) : (
            <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="8" y1="8" x2="92" y2="92">
              {stops.flatMap((c, i) => [
                <stop key={`${i}a`} offset={i / stops.length + 0.06} stopColor={c} />,
                <stop key={`${i}b`} offset={(i + 1) / stops.length - 0.06} stopColor={c} />,
              ])}
            </linearGradient>
          ))}
        {refill ? (
          <circle
            cx="50"
            cy="50"
            r={R_FULL}
            fill="none"
            stroke="rgb(255 255 255 / 0.13)"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
        ) : (
          <circle cx="50" cy="50" r="47.5" fill="#1a1c20" stroke="#4a4e56" strokeWidth="4" />
        )}
        {f > 0 && (
          <>
            <circle
              cx="50"
              cy="50"
              r={(R_CORE + outer) / 2}
              fill="none"
              stroke={secondaryHex ? `url(#${id})` : hex}
              strokeWidth={outer - R_CORE}
            />
            {texture}
            <circle
              cx="50"
              cy="50"
              r={outer}
              fill="none"
              stroke={`rgb(255 255 255 / ${dark ? 0.5 : 0.2})`}
              strokeWidth={dark ? 1.2 : 0.8}
            />
            {size >= 56 &&
              [0.3, 0.55, 0.8].map((t) => (
                <circle
                  key={t}
                  cx="50"
                  cy="50"
                  r={R_CORE + (outer - R_CORE) * t}
                  fill="none"
                  stroke={dark ? 'rgb(255 255 255 / 0.17)' : 'rgb(0 0 0 / 0.16)'}
                  strokeWidth="0.7"
                />
              ))}
          </>
        )}
        <circle
          cx="50"
          cy="50"
          r="15"
          fill="#0c0d0f"
          stroke={refill ? '#a98d66' : '#4a4e56'}
          strokeWidth="6"
        />
      </svg>
      {f > 0 && (
        <span
          className="spool-sheen"
          style={
            {
              '--r0': `${R_CORE * 2}%`,
              '--r1': `${outer * 2}%`,
              '--gloss': GLOSS[finish ?? 'glossy'] ?? 0.26,
            } as React.CSSProperties
          }
        />
      )}
    </span>
  );
};
