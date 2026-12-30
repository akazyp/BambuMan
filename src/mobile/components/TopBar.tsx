import React from 'react';
import { Printer, CameraOff, Flashlight, RefreshCw, Search, Wifi, WifiOff } from 'lucide-react';
import type { ScanMode } from '@shared/types';
import type { ConnectionState } from '../types';

interface TopBarProps {
  mode: ScanMode;
  onSwitchMode: (mode: ScanMode) => void;
  cameraActive: boolean;
  torchOn: boolean;
  onToggleTorch: () => void;
  onStopCamera: () => void;
  connectionState: ConnectionState;
  onRetryConnect: () => void;
  onPrinter: () => void;
  disabled?: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  onSwitchMode,
  cameraActive,
  torchOn,
  onToggleTorch,
  onStopCamera,
  connectionState,
  onRetryConnect,
  onPrinter,
  disabled = false,
}) => {
  const connBadge =
    connectionState === 'connected'
      ? {
          cls: 'text-[#4ade80]',
          label: '已连接',
          icon: <Wifi className="h-3 w-3" />,
        }
      : connectionState === 'expired'
        ? {
            cls: 'text-[#ff8b83]',
            label: '需重扫',
            icon: <WifiOff className="h-3 w-3" />,
          }
        : connectionState === 'connecting'
          ? {
              cls: 'text-[#fbbf24]',
              label: '连接中',
              icon: <Wifi className="h-3 w-3" />,
            }
          : {
              cls: 'text-[#ff8b83]',
              label: '已断开',
              icon: <WifiOff className="h-3 w-3" />,
            };

  return (
    <header className="relative z-20 shrink-0 px-3.5 pb-2 pt-[max(10px,env(safe-area-inset-top))] max-[361px]:px-2.5">
      <div className="flex items-center justify-between gap-2 whitespace-nowrap">
        {/* 入库 / 查库存 双模式切换 */}
        <div
          role="tablist"
          aria-label="扫描模式"
          className="inline-flex items-center rounded-lg bg-[#1b1d21] p-1 max-[361px]:[&>button]:px-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'add'}
            disabled={disabled}
            onClick={() => onSwitchMode('add')}
            className={`h-9 rounded-md px-3 text-[13px] font-semibold transition active:scale-95 disabled:opacity-50 ${
              mode === 'add' ? 'bg-[#14c65a] text-[#04210f]' : 'text-[#a9adb5]'
            }`}
          >
            入库
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'lookup'}
            disabled={disabled}
            onClick={() => onSwitchMode('lookup')}
            className={`inline-flex h-9 items-center gap-1 rounded-md px-3 text-[13px] font-semibold transition active:scale-95 disabled:opacity-50 ${
              mode === 'lookup' ? 'bg-sky-400 text-[#041826]' : 'text-[#a9adb5]'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            查库存
          </button>
        </div>

        {/* 右侧控制：补光灯 + 关相机 + 连接状态 */}
        <div className="flex items-center gap-1.5">
          {!cameraActive && mode === 'add' && (
            <button
              type="button"
              aria-label="打印机"
              disabled={disabled}
              onClick={onPrinter}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white/8 px-2 text-xs font-medium text-fg active:bg-lift"
            >
              <Printer className="size-4" />
              <span className="max-[361px]:hidden">打印机</span>
            </button>
          )}
          {cameraActive && (
            <>
              <button
                type="button"
                aria-label={torchOn ? '关闭补光灯' : '打开补光灯'}
                onClick={onToggleTorch}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-full ring-1 backdrop-blur-xl transition active:scale-95 ${
                  torchOn
                    ? 'bg-[#f5a524] text-[#1a1102] ring-[#f5a524]/60'
                    : 'bg-[#131417]/82 text-[#f2f3f5] ring-white/12'
                }`}
              >
                <Flashlight className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="关闭实时摄像头"
                onClick={onStopCamera}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-[#131417]/82 text-[#a9adb5] ring-1 ring-white/12 backdrop-blur-xl transition active:scale-95"
              >
                <CameraOff className="h-4 w-4" />
              </button>
            </>
          )}

          <span
            role="status"
            className={`inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium ${cameraActive ? 'bg-stage/90' : ''} ${connBadge.cls}`}
          >
            <span className="max-[361px]:hidden">{connBadge.icon}</span>
            <span>{connBadge.label}</span>
          </span>
        </div>
      </div>

      {/* 断线引导条：清晰说明下一步，不遮挡取景框 */}
      {connectionState === 'disconnected' && (
        <div className="a-card mt-2 flex items-center justify-between gap-2.5 rounded-lg bg-[#1b1416]/94 px-3 py-2 ring-1 ring-[#ff6b61]/35 backdrop-blur-xl">
          <div className="min-w-0 flex-1 text-xs leading-snug text-[#ffd3cf]">
            请连到同一局域网并点「重连」。仍未连接时，在 Mac 端打开「手机 → 连不上？」。
          </div>
          <button
            type="button"
            onClick={onRetryConnect}
            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-white/10 px-2.5 text-xs font-semibold text-white active:scale-95"
          >
            <RefreshCw className="h-3 w-3" />
            重连
          </button>
        </div>
      )}
    </header>
  );
};
