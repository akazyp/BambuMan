import React from 'react';
import { Camera, CameraOff, ImagePlus, Keyboard, Loader2, Play, QrCode, ShieldAlert } from 'lucide-react';
import type { ScanMode } from '@shared/types';
import type { CameraIssue, ConnectionState } from '../types';
import { SpoolGlyph } from '../../desktop/components/SpoolGlyph';

interface ViewfinderProps {
  mode: ScanMode;
  cameraActive: boolean;
  startingCamera: boolean;
  paused: boolean;
  overlayOpen: boolean;
  singleUploading: boolean;
  liveHint: string;
  cameraIssue: CameraIssue;
  connectionState: ConnectionState;
  frameRef?: React.RefObject<HTMLDivElement>;
  onStartCamera: () => void;
  onTogglePause: () => void;
  onTriggerPhoto: () => void;
  onTriggerAlbum: () => void;
  onOpenManual: () => void;
}

export const Viewfinder: React.FC<ViewfinderProps> = ({
  mode,
  cameraActive,
  startingCamera,
  paused,
  overlayOpen,
  singleUploading,
  liveHint,
  cameraIssue,
  connectionState,
  frameRef,
  onStartCamera,
  onTogglePause,
  onTriggerPhoto,
  onTriggerAlbum,
  onOpenManual,
}) => {
  const isAdd = mode === 'add';
  const primary = isAdd ? 'bg-[#14c65a] text-[#04210f]' : 'bg-sky-400 text-[#041826]';
  const cornerCls = isAdd ? 'border-[#14c65a]' : 'border-sky-400';
  const beamCls = isAdd
    ? 'from-transparent via-[#14c65a] to-transparent'
    : 'from-transparent via-sky-400 to-transparent';

  // 凭证失效（401 / 4001 / 缺少凭证）时的清晰指引
  if (connectionState === 'expired') {
    return (
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-2 no-bar">
        <div className="a-card my-auto flex w-full max-w-[336px] items-center gap-3 rounded-2xl bg-[#131417]/95 p-3 ring-1 ring-[#ff6b61]/35 backdrop-blur-xl">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#ff6b61]/15 text-[#ff8b83]">
            <QrCode className="h-4 w-4" />
          </div>
          <div className="min-w-0 text-left">
            <h2 className="text-sm font-bold text-[#f2f3f5]">连接已失效</h2>
            <p className="mt-0.5 text-xs text-[#a9adb5]">请重新扫电脑上的二维码</p>
          </div>
        </div>
      </div>
    );
  }

  // 实时取景中：取景框与实际裁切区域对齐 + 极短状态指示
  if (cameraActive) {
    const scanning = !paused && !overlayOpen && !singleUploading && connectionState !== 'disconnected';
    return (
      <div className="live-stage">
        <div
          ref={frameRef}
          role="group"
          aria-label="标签取景框"
          className="relative h-full max-h-[340px] w-full max-w-[350px] rounded-2xl border border-white/18 bg-black/5 shadow-[0_0_0_1px_rgb(0_0_0_/_0.25)]"
        >
          <span
            className={`absolute -left-0.5 -top-0.5 h-6 w-6 rounded-tl-2xl border-l-[3px] border-t-[3px] ${cornerCls}`}
          />
          <span
            className={`absolute -right-0.5 -top-0.5 h-6 w-6 rounded-tr-2xl border-r-[3px] border-t-[3px] ${cornerCls}`}
          />
          <span
            className={`absolute -bottom-0.5 -left-0.5 h-6 w-6 rounded-bl-2xl border-b-[3px] border-l-[3px] ${cornerCls}`}
          />
          <span
            className={`absolute -bottom-0.5 -right-0.5 h-6 w-6 rounded-br-2xl border-b-[3px] border-r-[3px] ${cornerCls}`}
          />

          {scanning && (
            <div
              className={`scan-beam absolute left-3 right-3 h-[2px] rounded-full bg-gradient-to-r ${beamCls}`}
            />
          )}

          {paused ? (
            <button
              type="button"
              onClick={onTogglePause}
              aria-label="继续扫描"
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-2xl bg-black/50 backdrop-blur-[2px]"
            >
              <span className={`flex h-12 w-12 items-center justify-center rounded-full ${primary}`}>
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              </span>
              <span className="text-xs font-semibold text-white">已暂停</span>
            </button>
          ) : (
            <div className="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex justify-center">
              <div className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#131417]/82 px-3 py-1 text-[11px] font-medium text-[#f2f3f5] ring-1 ring-white/12 backdrop-blur-xl">
                {singleUploading ? (
                  <>
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#14c65a]" />
                    <span className="truncate">识别中…</span>
                  </>
                ) : (
                  <>
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        isAdd ? 'bg-[#14c65a] animate-pulse' : 'bg-sky-400 animate-pulse'
                      }`}
                    />
                    <span className="truncate">{liveHint}</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 相机权限被拒绝
  if (cameraIssue === 'denied') {
    return (
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-2 no-bar">
        <div className="a-card w-full max-w-[350px] my-auto shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[#f5a524]/15 text-[#fbbf24]">
              <ShieldAlert className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-bold text-[#f2f3f5]">还没打开相机权限</h2>
          </div>

          <div className="mt-3 space-y-1.5 border-y border-white/10 py-3 text-xs leading-relaxed text-[#d4d7dd]">
            <div>
              <span className="font-semibold text-white">iPhone (Safari)：</span>
              地址栏菜单 → 网站设置 → 相机 → 允许后刷新
            </div>
            <div className="border-t border-white/8 pt-1.5">
              <span className="font-semibold text-white">安卓 (Chrome)：</span>
              右上角菜单 → 设置 → 网站设置 → 摄像头 → 允许后刷新
            </div>
          </div>

          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={onTriggerPhoto}
              className={`inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg ${primary} px-3 text-xs font-bold active:scale-[0.98]`}
            >
              <Camera className="h-4 w-4" />
              改用拍照
            </button>
            <button
              type="button"
              onClick={onStartCamera}
              className="inline-flex h-11 items-center justify-center rounded-lg bg-[#26282d] px-4 text-xs font-semibold text-[#f2f3f5] active:scale-[0.98]"
            >
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 浏览器不支持实时取景 / 无可用摄像头 / 启动失败
  if (cameraIssue === 'unsupported' || cameraIssue === 'not_found' || cameraIssue === 'failed') {
    const title =
      cameraIssue === 'unsupported'
        ? '不支持实时取景'
        : cameraIssue === 'not_found'
          ? '未检测到摄像头'
          : '打不开实时摄像头';
    const desc =
      cameraIssue === 'unsupported'
        ? '可直接用拍照识别标签。'
        : cameraIssue === 'not_found'
          ? '可从相册选图或手动选款。'
          : '可能被其他应用占用，可改用拍照或重试。';

    return (
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-2 no-bar">
        <div className="a-card w-full max-w-[344px] my-auto shrink-0 text-center">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-white/[0.06] text-[#a9adb5]">
            <CameraOff className="h-5 w-5" />
          </div>
          <h2 className="mt-2.5 text-sm font-bold text-[#f2f3f5]">{title}</h2>
          <p className="mt-1 text-xs text-[#a9adb5]">{desc}</p>

          <div className="mt-3.5 flex gap-2">
            {cameraIssue === 'not_found' ? (
              <>
                <button
                  type="button"
                  onClick={onTriggerAlbum}
                  className={`inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg ${primary} px-3 text-xs font-bold active:scale-[0.98]`}
                >
                  <ImagePlus className="h-4 w-4" />
                  相册选图
                </button>
                <button
                  type="button"
                  onClick={onOpenManual}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#26282d] px-3 text-xs font-semibold text-[#f2f3f5] active:scale-[0.98]"
                >
                  <Keyboard className="h-4 w-4" />
                  手动选款
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onTriggerPhoto}
                  className={`inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg ${primary} px-3 text-xs font-bold active:scale-[0.98]`}
                >
                  <Camera className="h-4 w-4" />
                  拍照识别
                </button>
                {cameraIssue === 'failed' && (
                  <button
                    type="button"
                    onClick={onStartCamera}
                    className="inline-flex h-11 items-center justify-center rounded-lg bg-[#26282d] px-4 text-xs font-semibold text-[#f2f3f5] active:scale-[0.98]"
                  >
                    重试
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 参数区示意只出现在待机态，不模拟已开启的相机。
  return (
    <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-2 no-bar">
      <div className="m-auto flex w-full shrink-0 flex-col items-center text-center">
        <div
          className="label-guide mb-5 flex items-center gap-4 rounded-lg border border-white/20 bg-panel p-3.5"
          aria-hidden
        >
          <SpoolGlyph hex="#949aa4" size={58} />
          <div className={`space-y-1 rounded border-2 p-2 text-left text-xs font-medium ${cornerCls}`}>
            {['耗材编码', '净重', '打印温度'].map((label) => (
              <div key={label} className="flex items-center justify-between gap-4">
                {label}
                <span className="h-px w-9 bg-white/30" />
              </div>
            ))}
          </div>
        </div>
        <h1 className="text-lg font-semibold">对准标签上的参数表</h1>
        <p className="mt-1.5 text-[13px] text-dim">
          {isAdd ? '拍清耗材编码和净重' : '只查余量和位置，不入库'}
        </p>

        <button
          type="button"
          disabled={startingCamera || singleUploading}
          onClick={onStartCamera}
          className={`mt-5 inline-flex h-12 w-full max-w-[220px] items-center justify-center gap-2 rounded-lg text-sm font-bold transition active:scale-[0.98] disabled:opacity-60 ${primary}`}
        >
          {startingCamera || singleUploading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Camera className="h-4 w-4" />
          )}
          {startingCamera ? '正在打开相机…' : singleUploading ? '识别中…' : '开启实时扫描'}
        </button>
      </div>
    </div>
  );
};
