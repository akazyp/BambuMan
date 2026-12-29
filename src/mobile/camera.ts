import type { CameraIssue } from './types';
export function classifyCameraError(err: unknown): CameraIssue {
  if (err instanceof DOMException || (err && typeof err === 'object' && 'name' in err)) {
    const name = String((err as { name?: string }).name);
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return 'denied';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return 'not_found';
    }
  }
  return 'failed';
}

const MIN_CROP_PX = 16;

export function computeCoverCrop(
  video: HTMLVideoElement,
  frameEl: HTMLElement | null,
): { sx: number; sy: number; sw: number; sh: number } | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const videoRect = video.getBoundingClientRect();

  if (frameEl && videoRect.width > 0 && videoRect.height > 0) {
    const frameRect = frameEl.getBoundingClientRect();
    if (frameRect.width > 0 && frameRect.height > 0) {
      // object-cover：视频按较大比例铺满并居中裁切
      const scale = Math.max(videoRect.width / vw, videoRect.height / vh);
      const renderedW = vw * scale;
      const renderedH = vh * scale;
      const offsetX = (videoRect.width - renderedW) / 2;
      const offsetY = (videoRect.height - renderedH) / 2;

      // 精确按取景框边界裁切（不外扩），仅与视频可见区域取交集，避免带入框外相邻编码
      const left = Math.max(videoRect.left, frameRect.left);
      const top = Math.max(videoRect.top, frameRect.top);
      const right = Math.min(videoRect.right, frameRect.right);
      const bottom = Math.min(videoRect.bottom, frameRect.bottom);

      if (right > left && bottom > top) {
        // 起点向内取整、终点向内取整，保证裁切区不越出框线
        const sx = Math.max(0, Math.min(vw - 1, Math.ceil((left - videoRect.left - offsetX) / scale)));
        const sy = Math.max(0, Math.min(vh - 1, Math.ceil((top - videoRect.top - offsetY) / scale)));
        const ex = Math.max(sx + 1, Math.min(vw, Math.floor((right - videoRect.left - offsetX) / scale)));
        const ey = Math.max(sy + 1, Math.min(vh, Math.floor((bottom - videoRect.top - offsetY) / scale)));
        const sw = ex - sx;
        const sh = ey - sy;

        if (sw >= MIN_CROP_PX && sh >= MIN_CROP_PX) {
          return { sx, sy, sw, sh };
        }
      }
    }
  }

  // 旋转手机或刚打开相机时等下一帧，避免误读框外的标签。
  return null;
}
