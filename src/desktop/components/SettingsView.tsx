import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FolderOpen, FolderPlus, Upload } from 'lucide-react';
import type { AppInfo, AppSettings, Brand, SpoolItem, FilamentSpec, SpoolFormat } from '@shared/types';
import { userGuide } from '@shared/guidance';
import appIcon from '../assets/icon.png';
import { FORMAT_LABEL, formatWeight } from '../labels';
import { lookOf } from '../look';
import { InlineEdit } from './InlineEdit';
import { Button, Modal, Segmented, Swatch, Toggle } from './ui';

interface SettingsViewProps {
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  settings: AppSettings;
  appInfo: AppInfo | null;
  labelMemoryCount: number;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<boolean | undefined>;
  onClearLabelMemory: () => void;
  onExportJson: () => void;
  onImportJson: (mode: 'replace' | 'merge_catalog') => void;
  onUnbindBarcode: (barcode: string, specId: string) => void;
}

const pages = ['库存与扫码', '数据与备份'] as const;
const Group: React.FC<{ title: string; extra?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  extra,
  children,
}) => (
  <section className="mb-8">
    <div className="mb-1 flex min-h-8 items-center justify-between gap-4 border-b border-line-2 pb-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {extra}
    </div>
    <div className="divide-y divide-line">{children}</div>
  </section>
);

const Row: React.FC<{ title: string; hint?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  hint,
  children,
}) => (
  <div className="flex min-h-16 items-center justify-between gap-8 py-3.5">
    <div className="min-w-0">
      <h3 className="text-sm font-medium">{title}</h3>
      {hint && <div className="mt-1 text-[13px] leading-relaxed text-dim">{hint}</div>}
    </div>
    <div className="flex shrink-0 items-center gap-3">{children}</div>
  </div>
);

type Confirm = { title: string; text: string; action: string; run: () => void };

export const SettingsView: React.FC<SettingsViewProps> = (props) => {
  const {
    settings,
    brands,
    specs,
    spools,
    appInfo,
    labelMemoryCount,
    onUpdateSettings: update,
    onClearLabelMemory,
    onExportJson,
    onImportJson,
    onUnbindBarcode,
  } = props;
  const [page, setPage] = useState<(typeof pages)[number]>('库存与扫码');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [openError, setOpenError] = useState('');
  const brandsWithColors = useMemo(() => new Set(specs.map((s) => s.brandId)).size, [specs]);
  const [threshold, setThreshold] = useState(settings.lowStockThresholdG);
  useEffect(() => setThreshold(settings.lowStockThresholdG), [settings.lowStockThresholdG]);

  const dragging = useRef(false);
  const saveThreshold = async (value: number) => {
    if (value !== settings.lowStockThresholdG && !(await update({ lowStockThresholdG: value }))) {
      setThreshold(settings.lowStockThresholdG);
    }
  };

  const { remaining, active } = useMemo(() => {
    const remaining = new Map<string, number>();
    let active = 0;
    for (const sp of spools) {
      if (sp.status === 'empty') continue;
      active++;
      remaining.set(sp.specId, (remaining.get(sp.specId) ?? 0) + sp.remainingG);
    }
    return { remaining, active };
  }, [spools]);

  const low = useMemo(
    () =>
      specs
        .filter((s) => (remaining.get(s.id) ?? Infinity) <= threshold)
        .sort((a, b) => remaining.get(a.id)! - remaining.get(b.id)!),
    [remaining, specs, threshold],
  );
  const bound = useMemo(
    () => specs.flatMap((spec) => spec.barcodes.map((code) => ({ code, spec }))),
    [specs],
  );
  const openSafely = async (action: () => Promise<void>) => {
    setOpenError('');
    try {
      await action();
    } catch (err) {
      setOpenError(userGuide(err, 'startup'));
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="app-drag flex h-[68px] shrink-0 items-center gap-12 border-b border-line px-6">
        <h1 className="text-xl font-semibold">设置</h1>
        <nav className="flex h-full items-stretch gap-8" aria-label="设置分类">
          {pages.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={page === p}
              onClick={() => setPage(p)}
              className={`border-b-2 px-1 pt-0.5 text-sm ${page === p ? 'border-accent font-semibold text-fg' : 'border-transparent text-dim hover:text-fg'}`}
            >
              {p}
            </button>
          ))}
        </nav>
      </header>
      <div key={page} className="min-h-0 flex-1 overflow-y-auto px-9 pb-10 pt-8">
        <div className="mx-auto max-w-[960px]">
          {page === '库存与扫码' && (
            <>
              <Group
                title="低库存提醒"
                extra={
                  <span className="num text-[13px] text-dim" aria-live="polite">
                    {low.length ? `${low.length} 款快用完` : '暂无低库存耗材'}
                  </span>
                }
              >
                <div className="flex items-center justify-between gap-12 py-5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="shrink-0">同款总余量 ≤</span>
                      <strong className="num text-base text-warn">
                        <InlineEdit
                          grams
                          value={String(threshold)}
                          label="编辑低库存阈值"
                          inputLabel="低库存阈值（克）"
                          validate={(v) =>
                            /^\d+$/.test(v) && +v >= 50 && +v <= 1000 && +v % 50 === 0
                              ? ''
                              : '请输入 50 至 1000，按 50 克递增'
                          }
                          onSave={(v) => saveThreshold(Number(v))}
                        />
                      </strong>
                    </div>
                    {low.length > 0 && (
                      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-dim">
                        {low.slice(0, 3).map((s) => (
                          <span
                            key={s.id}
                            title={`${s.series} ${s.colorName}`}
                            className="flex max-w-full items-center gap-1.5"
                          >
                            <Swatch {...lookOf(s)} className="size-4 shrink-0 rounded-sm" />
                            <span className="max-w-28 truncate">{s.colorName}</span>
                            {formatWeight(remaining.get(s.id)!)}
                          </span>
                        ))}
                        {low.length > 3 && <span>另 {low.length - 3} 款</span>}
                      </div>
                    )}
                  </div>
                  <div className="w-[42%] shrink-0">
                    <input
                      type="range"
                      aria-label="低库存阈值"
                      aria-valuetext={formatWeight(threshold)}
                      min={50}
                      max={1000}
                      step={50}
                      value={threshold}
                      onPointerDown={(e) => {
                        dragging.current = true;
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onLostPointerCapture={(e) => {
                        if (!dragging.current) return;
                        dragging.current = false;
                        void saveThreshold(Number(e.currentTarget.value));
                      }}
                      onChange={(e) => {
                        const value = Number(e.target.value);
                        setThreshold(value);
                        if (!dragging.current) void saveThreshold(value);
                      }}
                      className="slider h-2!"
                      style={{ '--v': (threshold - 50) / 9.5, '--c': '#f5a524' } as React.CSSProperties}
                    />
                    <div className="num mt-1 flex justify-between text-xs text-dim">
                      <span>50 g</span>
                      <span>1 kg</span>
                    </div>
                  </div>
                </div>
              </Group>

              <Group title="扫码入库">
                <Row title="默认包装">
                  <Segmented<SpoolFormat>
                    label="默认包装"
                    value={settings.defaultScanFormat}
                    onChange={(v) => void update({ defaultScanFormat: v })}
                    className="w-52"
                    options={(['spool', 'refill'] as const).map((value) => ({
                      value,
                      label: FORMAT_LABEL[value],
                    }))}
                  />
                </Row>
                <Row title="标签识别记忆">
                  {labelMemoryCount > 0 && (
                    <span className="num text-sm text-dim">已记住 {labelMemoryCount} 条</span>
                  )}
                  <Toggle
                    checked={settings.autoAddKnownLabels !== false}
                    onChange={(v) => void update({ autoAddKnownLabels: v })}
                  >
                    确认过的标签直接入库
                  </Toggle>
                  {labelMemoryCount > 0 && (
                    <Button
                      kind="ghost"
                      onClick={() =>
                        setConfirm({
                          title: '清空识别记忆',
                          text: `清空 ${labelMemoryCount} 条记忆？下次扫码需要重新确认。`,
                          action: '确认清空',
                          run: onClearLabelMemory,
                        })
                      }
                    >
                      清空识别记忆
                    </Button>
                  )}
                </Row>
              </Group>

              {bound.length > 0 && (
                <Group
                  title="包装条码"
                  extra={<span className="text-[13px] text-dim">已绑定 {bound.length} 条</span>}
                >
                  {bound.map(({ code, spec }) => (
                    <div key={`${code}-${spec.id}`} className="flex min-h-12 items-center gap-3 py-1">
                      <Swatch {...lookOf(spec)} className="size-6 shrink-0 rounded" />
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {brands.find((b) => b.id === spec.brandId)?.shortName} {spec.series} ·{' '}
                        {spec.colorName}
                      </span>
                      <span className="selectable max-w-[40%] break-all font-mono text-[13px] text-dim">
                        {code}
                      </span>
                      <Button
                        kind="ghost"
                        aria-label={`解绑 ${code}`}
                        onClick={() =>
                          setConfirm({
                            title: '解除条码绑定',
                            text: `解除 ${code} 和「${spec.colorName}」的绑定？现有料卷会保留。`,
                            action: '确认解绑',
                            run: () => onUnbindBarcode(code, spec.id),
                          })
                        }
                      >
                        解绑
                      </Button>
                    </div>
                  ))}
                </Group>
              )}
            </>
          )}

          {page === '数据与备份' && (
            <>
              {openError && (
                <p role="alert" className="mb-3 text-sm text-danger">
                  {openError}
                </p>
              )}
              <Group title="本机数据">
                <Row title={`在库 ${active} 卷 · 已用完 ${spools.length - active} 卷`}>
                  <Button onClick={() => void openSafely(window.bambuApi!.openDataDir)}>
                    <FolderOpen className="size-4" />
                    打开文件夹
                  </Button>
                </Row>
                <Row
                  title={`${brands.length} 个品牌，其中 ${brandsWithColors} 个有色卡 · ${specs.length.toLocaleString('zh-CN')} 款色卡`}
                >
                  <Button onClick={() => onImportJson('merge_catalog')}>
                    <FolderPlus className="size-4" />
                    导入色卡包
                  </Button>
                </Row>
              </Group>
              <Group
                title="备份与恢复"
                extra={<span className="text-sm text-dim">每日首次修改前自动备份，保留 14 份</span>}
              >
                <Row title="库存、目录与设置" hint="选文件后先预览，再确认恢复。导出的备份不含打印机访问码">
                  <Button onClick={() => onImportJson('replace')}>
                    <Upload className="size-4" />
                    从备份恢复
                  </Button>
                  <Button kind="primary" onClick={onExportJson}>
                    <Download className="size-4" />
                    导出备份
                  </Button>
                </Row>
              </Group>
              <section className="flex items-center gap-4 border-t border-line pt-5">
                <img src={appIcon} alt="" className="size-11" />
                <div className="flex-1 text-[13px] text-dim">
                  <div className="mb-1 text-sm font-medium text-fg">
                    BambuMan <span className="num ml-1 font-normal text-dim">{appInfo?.version}</span>
                  </div>
                  非官方工具，与拓竹及各耗材品牌无隶属关系
                  <button
                    type="button"
                    className="ml-2 text-dim underline underline-offset-4 hover:text-fg focus-visible:outline"
                    onClick={() => void openSafely(window.bambuApi!.openSource)}
                  >
                    查看源码
                  </button>
                </div>
                <Button kind="ghost" onClick={() => void openSafely(window.bambuApi!.openNotices)}>
                  数据来源和许可
                </Button>
              </section>
            </>
          )}
        </div>
      </div>
      {confirm && (
        <Modal
          title={confirm.title}
          width={430}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button autoFocus onClick={() => setConfirm(null)}>
                取消
              </Button>
              <Button
                kind="danger"
                onClick={() => {
                  setConfirm(null);
                  confirm.run();
                }}
              >
                {confirm.action}
              </Button>
            </>
          }
        >
          <p className="break-words text-sm leading-relaxed text-dim">{confirm.text}</p>
        </Modal>
      )}
    </div>
  );
};
