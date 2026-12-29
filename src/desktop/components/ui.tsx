import React, { useEffect, useRef, useState } from 'react';
import { Minus, Plus, Search, X } from 'lucide-react';
import type { FilamentSpec } from '@shared/types';
import { isDarkHex } from '../labels';
import { SPECK_LABEL, type Look } from '../look';

type BtnKind = 'primary' | 'soft' | 'ghost' | 'danger';

const BTN: Record<BtnKind, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-110',
  soft: 'bg-white/8 text-fg hover:bg-white/14',
  ghost: 'text-dim hover:bg-white/8 hover:text-fg',
  danger: 'bg-danger/15 text-danger hover:bg-danger/25',
};

export const Button: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind }> = ({
  kind = 'soft',
  className = '',
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    className={`inline-flex h-[34px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3.5 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${BTN[kind]} ${className}`}
    {...rest}
  />
);

export const IconButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }
> = ({ label, active, className = '', type = 'button', ...rest }) => (
  <button
    type={type}
    aria-label={label}
    title={label}
    className={`inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-40 ${
      active ? 'bg-white/16 text-fg' : 'text-dim hover:bg-white/8 hover:text-fg'
    } ${className}`}
    {...rest}
  />
);

/** 需要点两下才会执行的危险操作 */
export const ConfirmButton: React.FC<{
  label: string;
  confirmLabel?: string;
  icon: React.ReactNode;
  onConfirm: () => void;
}> = ({ label, confirmLabel = '确认删除', icon, onConfirm }) => {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 2600);
    return () => clearTimeout(t);
  }, [armed]);
  return armed ? (
    <Button
      kind="danger"
      className="a-fade"
      onClick={() => {
        setArmed(false);
        onConfirm();
      }}
    >
      {confirmLabel}
    </Button>
  ) : (
    <IconButton label={label} onClick={() => setArmed(true)}>
      {icon}
    </IconButton>
  );
};

export interface SegOption<T extends string> {
  value: T;
  label: React.ReactNode;
  title?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className = '',
  label,
}: {
  value: T;
  options: Array<SegOption<T>>;
  onChange: (v: T) => void;
  className?: string;
  label?: string;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    <div
      role="group"
      aria-label={label}
      className={`relative grid h-[34px] rounded-lg bg-white/6 p-[3px] ${className}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        className="absolute inset-y-[3px] left-[3px] rounded-[5px] bg-white/14 transition-transform duration-300 ease-out-soft"
        style={{ width: `calc((100% - 6px) / ${options.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] px-3 text-[13px] font-medium transition-colors ${
            o.value === value ? 'text-fg' : 'text-dim hover:text-fg'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const Chip: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }> = ({
  active,
  className = '',
  ...rest
}) => (
  <button
    type="button"
    aria-pressed={active}
    className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors ${
      active ? 'bg-white/14 text-fg' : 'text-dim hover:bg-white/6 hover:text-fg'
    } ${className}`}
    {...rest}
  />
);

export const Toggle: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
  disabled?: boolean;
  title?: string;
}> = ({ checked, onChange, children, disabled, title }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    title={title}
    onClick={() => onChange(!checked)}
    className="inline-flex items-center gap-2.5 text-left text-[13px] text-dim transition hover:text-fg disabled:opacity-50"
  >
    <span
      className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-white/16'}`}
    >
      <span
        className={`absolute left-[2px] top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform duration-200 ${
          checked ? 'translate-x-3' : ''
        }`}
      />
    </span>
    <span>{children}</span>
  </button>
);

export const Stepper: React.FC<{
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  label: string;
}> = ({ value, onChange, min, max, label }) => {
  const set = (v: number) => onChange(Math.max(min, Math.min(max, v)));
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-[34px] shrink-0 items-center rounded-md bg-white/6"
    >
      <IconButton label="减一" disabled={value <= min} onClick={() => set(value - 1)}>
        <Minus className="h-3.5 w-3.5" />
      </IconButton>
      <input
        value={value}
        inputMode="numeric"
        aria-label={label}
        onFocus={(e) => e.target.select()}
        onChange={(e) => set(Number(e.target.value.replace(/\D/g, '')) || min)}
        className="num w-7 bg-transparent text-center text-[13px] font-medium outline-none"
      />
      <IconButton label="加一" disabled={value >= max} onClick={() => set(value + 1)}>
        <Plus className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
};

export const SearchField: React.FC<{
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  className?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}> = ({ value, onChange, placeholder, autoFocus, className = '', onKeyDown }) => (
  <div className={`relative ${className}`}>
    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      aria-label={placeholder}
      autoFocus={autoFocus}
      className="field !pl-9 !pr-8"
    />
    {value && (
      <button
        type="button"
        aria-label="清空搜索"
        onClick={() => onChange('')}
        className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded text-dim hover:text-fg"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    )}
  </div>
);

export const Field: React.FC<{ label: string; children: React.ReactNode; className?: string }> = ({
  label,
  children,
  className = '',
}) => (
  <label className={`block ${className}`}>
    <span className="mb-1.5 block text-xs text-dim">{label}</span>
    {children}
  </label>
);

export function swatchBg({ hex, secondaryHex, thirdHex, gradient }: Look): React.CSSProperties {
  if (!secondaryHex) return { backgroundColor: hex };
  const c = [hex, secondaryHex, ...(thirdHex ? [thirdHex] : [])];
  const stops = gradient
    ? c.join(', ')
    : c
        .map((x, i) => `${x} ${(i / c.length) * 100 + (i ? 4 : 0)}% ${((i + 1) / c.length) * 100 - 4}%`)
        .join(', ');
  return { backgroundColor: hex, backgroundImage: `linear-gradient(135deg, ${stops})` };
}

/** 平面色片（规格库、选色器用），质感由叠层表现 */
export const Swatch: React.FC<Look & { className?: string; children?: React.ReactNode }> = ({
  className = '',
  children,
  ...look
}) => (
  <span
    className={`relative block overflow-hidden ${isDarkHex(look.hex) ? 'swatch-dark' : 'shadow-[inset_0_0_0_1px_rgb(255_255_255/0.13)]'} ${className}`}
    style={swatchBg(look)}
  >
    {look.finish && look.finish !== 'glossy' && (
      <span
        className={`absolute inset-0 fin-${look.finish}`}
        style={SPECK_LABEL[look.finish] ? ({ '--speck': look.speck } as React.CSSProperties) : undefined}
      />
    )}
    {children}
  </span>
);

/** 保留厂商系列名中的空格和短横线，材质效果仅在样品上展示。 */
export const SeriesTag: React.FC<{ spec: FilamentSpec; className?: string }> = ({ spec, className = '' }) => (
  <span className={`min-w-0 truncate text-xs text-dim ${className}`} title={spec.series}>
    {spec.series}
  </span>
);

export const Modal: React.FC<{
  title: React.ReactNode;
  onClose: () => void;
  onSubmit?: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  dismissible?: boolean;
}> = ({ title, onClose, onSubmit, children, footer, width = 560, dismissible = true }) => {
  const titleId = React.useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const box = wrapRef.current;
    if (box && !box.contains(before)) box.querySelector<HTMLElement>('[role=dialog]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === 'Tab' && box) {
        // 焦点只在弹窗内循环
        const list = Array.from(
          box.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(.hidden), select, summary, textarea',
          ),
        ).filter((el) => el.tabIndex >= 0 && el.offsetParent !== null);
        const edge = e.shiftKey ? list[0] : list[list.length - 1];
        const inside = box.contains(document.activeElement);
        if (list.length && (!inside || document.activeElement === edge)) {
          e.preventDefault();
          (e.shiftKey ? list[list.length - 1] : list[0]).focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const Body = onSubmit ? 'form' : 'div';
  return (
    <div
      ref={wrapRef}
      className="a-fade fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <Body
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={
          onSubmit
            ? (e: React.FormEvent) => {
                e.preventDefault();
                onSubmit();
              }
            : undefined
        }
        className="a-pop flex max-h-full w-full flex-col overflow-hidden outline-none rounded-xl border border-line bg-panel shadow-xl"
        style={{ maxWidth: width }}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 py-3.5 pl-5 pr-3">
          <h2 id={titleId} className="min-w-0 truncate text-[15px] font-semibold">
            {title}
          </h2>
          <IconButton label="关闭" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
        {footer && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3.5">
            {footer}
          </footer>
        )}
      </Body>
    </div>
  );
};

/** 各页面统一的顶栏，同时是窗口拖拽区 */
export const TopBar: React.FC<{ title: string; meta?: React.ReactNode; children?: React.ReactNode }> = ({
  title,
  meta,
  children,
}) => (
  <header className="app-drag relative z-10 flex h-[68px] shrink-0 items-center justify-between gap-5 px-6">
    <div className="flex min-w-0 items-baseline gap-3">
      <h1 className="shrink-0 text-xl font-semibold">{title}</h1>
      {meta && <span className="num truncate text-[13px] text-dim">{meta}</span>}
    </div>
    <div className="flex min-w-0 shrink-0 items-center gap-2">{children}</div>
  </header>
);
