import React, { Suspense, useEffect, useRef, useState } from 'react';
import type { ThreeMfViewerProps } from './ThreeMfViewer';
import { Button } from './ui';
import { hexToRgb } from '@shared/colorUtils';

const ThreeMfViewer = React.lazy(() => import('./ThreeMfViewer'));

class PreviewBoundary extends React.Component<
  { children: React.ReactNode; onFail: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** 只降级模型区域。用真实网格的等轴投影画出配色，仍可在侧栏操作。 */
function FlatProjection({ preview, slotAppearances }: ThreeMfViewerProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const { min, max } = preview.boundingBox;
    const mid = min.map((n, i) => (n + max[i]) / 2);
    const span = Math.max(0.0001, ...min.map((n, i) => max[i] - n));
    const colors = new Map(slotAppearances.map((s) => [s.slotIndex, s.remappedHex ?? s.originalHex]));
    const paths: Array<{ z: number; points: number[]; color: string }> = [];
    const step = Math.max(1, Math.ceil(preview.triangleCount / 50000)) * 9;
    for (const { positions: p, slotIndex } of preview.buckets) {
      const rgb = hexToRgb(colors.get(slotIndex) || '#c5c9d1');
      for (let i = 0; i + 8 < p.length; i += step) {
        const points: number[] = [];
        let depth = 0;
        for (let j = i; j < i + 9; j += 3) {
          const x = (p[j] - mid[0]) / span,
            y = (p[j + 1] - mid[1]) / span,
            z = (p[j + 2] - mid[2]) / span;
          points.push(450 + 290 * (x + y), 355 + 160 * (x - y) - 350 * z);
          depth += x - y + z;
        }
        const a = p[i + 3] - p[i],
          b = p[i + 4] - p[i + 1],
          c = p[i + 5] - p[i + 2];
        const d = p[i + 6] - p[i],
          e = p[i + 7] - p[i + 1],
          f = p[i + 8] - p[i + 2];
        const nx = b * f - c * e,
          ny = c * d - a * f,
          nz = a * e - b * d;
        const light = Math.abs((nx * 0.2 - ny * 0.52 + nz * 0.83) / (Math.hypot(nx, ny, nz) || 1));
        const tone = [rgb.r, rgb.g, rgb.b].map((v) => Math.round(v * (0.54 + 0.46 * light) + light * 16));
        paths.push({ z: depth, points, color: 'rgb(' + tone.join(',') + ')' });
      }
    }
    ctx.clearRect(0, 0, 900, 710);
    ctx.lineWidth = 0.6;
    for (const { points: p, color } of paths.sort((a, b) => a.z - b.z)) {
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo(p[2], p[3]);
      ctx.lineTo(p[4], p[5]);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }, [preview, slotAppearances]);
  return (
    <canvas
      ref={canvas}
      aria-label="模型配色二维预览"
      width={900}
      height={710}
      className="min-h-0 w-full flex-1 object-contain"
    />
  );
}

export function ModelPreview(props: ThreeMfViewerProps) {
  const [flat, setFlat] = useState(false);
  if (flat)
    return (
      <div className="flex h-full flex-col p-5 pb-20">
        <FlatProjection {...props} />
        <div className="flex items-center justify-between gap-3 rounded-xl bg-panel p-4 text-[13px]">
          <div>
            <p className="font-medium">当前使用二维预览</p>
            <p className="mt-1 text-dim">三维显示暂不可用，仍可配色和导出。</p>
          </div>
          <Button onClick={() => setFlat(false)}>重试三维预览</Button>
        </div>
      </div>
    );
  return (
    <PreviewBoundary onFail={() => setFlat(true)}>
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center text-[13px] text-dim">加载 3D 预览…</div>
        }
      >
        <ThreeMfViewer {...props} onUnavailable={() => setFlat(true)} />
      </Suspense>
    </PreviewBoundary>
  );
}
