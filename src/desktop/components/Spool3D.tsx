import React, { useEffect, useRef, useState } from 'react';
import type { SpoolFormat } from '@shared/types';
import { FLOATS, SpoolRenderer, packLook, writeInstance } from '../gl/spoolRenderer';
import type { Look } from '../look';
import { SpoolGlyph } from './SpoolGlyph';

interface Spool3DProps {
  look: Look;
  format?: SpoolFormat;
  size: number;
}

/** 单个 3D 料卷预览，和色卡墙用同一个渲染器，可拖动旋转；只在变化时绘制 */
export const Spool3D: React.FC<Spool3DProps> = ({ look, format = 'spool', size }) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const drawRef = useRef<(() => void) | null>(null);
  const pose = useRef({ yaw: -0.5, pitch: 0.12 });
  const latest = useRef({ look, format });
  latest.current = { look, format };
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    let renderer: SpoolRenderer;
    try {
      renderer = new SpoolRenderer(canvas);
    } catch {
      setFailed(true);
      return;
    }
    host.appendChild(canvas);
    renderer.resize(size, size);
    const data = new Float32Array(FLOATS);
    let raf = 0;
    const draw = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        writeInstance(
          data,
          0,
          {
            x: 0,
            y: 0,
            z: 0,
            scale: 2.45,
            yaw: pose.current.yaw,
            pitch: pose.current.pitch,
            spin: 0.3,
            fill: 1,
            dim: 1,
            refill: latest.current.format === 'refill',
          },
          packLook(latest.current.look),
        );
        renderer.draw(data, 1, { reflect: 0, floor: 0, ambient: [0.3, 0.3, 0.33] });
      });
    };
    drawRef.current = draw;
    draw();
    return () => {
      drawRef.current = null;
      cancelAnimationFrame(raf);
      renderer.dispose();
      canvas.remove();
    };
  }, [size]);

  useEffect(() => drawRef.current?.(), [look, format]);

  if (failed) return <SpoolGlyph {...look} format={format} size={size * 0.8} />;
  return (
    <div
      ref={hostRef}
      title="拖动可以转着看"
      className="touch-none cursor-grab active:cursor-grabbing"
      style={{ width: size, height: size }}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        if (!(e.buttons & 1)) return;
        const p = pose.current;
        p.yaw = Math.max(-1.45, Math.min(1.45, p.yaw + e.movementX * 0.011));
        p.pitch = Math.max(-0.9, Math.min(0.9, p.pitch + e.movementY * 0.011));
        drawRef.current?.();
      }}
    />
  );
};
