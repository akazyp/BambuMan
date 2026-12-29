import { colorDistanceLab } from '@shared/colorUtils';

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`.toUpperCase();
}

/** 提取图片主色，按面积从大到小；感知色差小于 14 的视为同一种颜色 */
export function extractDominantColors(img: HTMLImageElement, count = 5): string[] {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 96 / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const buckets = new Map<string, { r: number; g: number; b: number; n: number }>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 180) continue;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    // 粗量化，抑制压缩噪点
    const key = [r, g, b].map((v) => Math.round(v / 24)).join(',');
    const cur = buckets.get(key);
    if (cur) {
      cur.r += r;
      cur.g += g;
      cur.b += b;
      cur.n += 1;
    } else buckets.set(key, { r, g, b, n: 1 });
  }

  const picked: string[] = [];
  for (const b of Array.from(buckets.values()).sort((x, y) => y.n - x.n)) {
    if (picked.length >= count) break;
    const hex = rgbToHex(b.r / b.n, b.g / b.n, b.b / b.n);
    if (!picked.some((p) => colorDistanceLab(p, hex) < 14)) picked.push(hex);
  }
  return picked;
}
