import React from 'react';
import {
  ClipboardCheck,
  Blend,
  Palette,
  Printer,
  Search,
  Settings2,
  Smartphone,
  Warehouse,
} from 'lucide-react';

export type NavTab = 'wall' | 'palette' | 'spools' | 'catalog' | 'ams' | 'records' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  connectedPhones: number;
  pendingCount: number;
  printerConnected: boolean;
  printing: boolean;
  onOpenPhoneModal: () => void;
  onOpenCommandPalette: () => void;
}

type IconType = React.ComponentType<{ className?: string }>;

/** 三卷叠放的料卷，库存页专用图标 */
const WallIcon: IconType = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    className={className}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    aria-hidden
  >
    <circle cx="9" cy="12" r="6.5" />
    <circle cx="9" cy="12" r="2" />
    <path d="M14 5.9a6.5 6.5 0 0 1 0 12.2M18 6.6a6.5 6.5 0 0 1 0 10.8" strokeLinecap="round" />
  </svg>
);

const NAV: Array<{ id: NavTab; label: string; icon: IconType }> = [
  { id: 'wall', label: '库存', icon: WallIcon },
  { id: 'spools', label: '收纳', icon: Warehouse },
  { id: 'catalog', label: '品牌', icon: Palette },
  { id: 'palette', label: '配色', icon: Blend },
  { id: 'ams', label: '打印机', icon: Printer },
  { id: 'records', label: '记录', icon: ClipboardCheck },
  { id: 'settings', label: '设置', icon: Settings2 },
];

const railBtn =
  'app-no-drag relative flex h-[54px] w-[62px] flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium transition-colors';

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  connectedPhones,
  pendingCount,
  printerConnected,
  printing,
  onOpenPhoneModal,
  onOpenCommandPalette,
}) => {
  return (
    <aside className="app-drag z-20 flex h-full w-[84px] shrink-0 flex-col items-center border-r border-line bg-stage pb-4 pt-[52px]">
      <nav className="relative flex flex-col gap-1" aria-label="主导航">
        {NAV.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-description={id === 'records' && pendingCount ? pendingCount + ' 条待核对' : undefined}
            aria-current={activeTab === id ? 'page' : undefined}
            onClick={() => onSelectTab(id)}
            className={`${railBtn} ${activeTab === id ? 'bg-white/9 text-fg [&>svg]:text-accent' : 'text-dim hover:bg-white/5 hover:text-fg'}`}
          >
            <Icon className="h-[19px] w-[19px]" />
            {label}
            {id === 'records' && pendingCount > 0 && (
              <span
                aria-hidden
                title={pendingCount + ' 条待核对'}
                className="num absolute right-1 top-1 min-w-4 rounded-full bg-warn px-1 text-center text-[10px] font-bold leading-4 text-black"
              >
                {pendingCount > 99 ? '99+' : pendingCount}
              </span>
            )}
            {id === 'ams' && printerConnected && (
              <span
                className={`absolute right-3.5 top-2 h-1.5 w-1.5 rounded-full bg-accent ${printing ? 'animate-pulse' : ''}`}
                title={printing ? '正在打印' : '打印机已连接'}
              />
            )}
          </button>
        ))}
      </nav>

      <div className="mt-auto flex flex-col gap-1">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          className={`${railBtn} text-dim hover:text-fg`}
          aria-label="快速入库 ⌘K"
          aria-keyshortcuts="Meta+k"
          title="输色号快速入库"
        >
          <Search className="h-[19px] w-[19px]" />
          ⌘K
        </button>
        <button
          type="button"
          onClick={onOpenPhoneModal}
          className={`${railBtn} text-dim hover:text-fg`}
          title="手机扫码"
        >
          <Smartphone className="h-[19px] w-[19px]" />
          手机
          {connectedPhones > 0 && (
            <span className="absolute right-3.5 top-2 h-1.5 w-1.5 rounded-full bg-accent" />
          )}
        </button>
      </div>
    </aside>
  );
};
