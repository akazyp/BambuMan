import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { GalleryHorizontal, LayoutGrid, List, Pipette, Plus, Printer, Smartphone, X } from 'lucide-react';
import { colorDistanceLab, colorDistanceLabel, colorDistanceHint } from '@shared/colorUtils';
import type { Brand, FilamentSpec, SpoolItem } from '@shared/types';
import { SpoolScene, type SceneInsets, type SceneMode, type SceneSpec } from '../gl/spoolScene';
import { MATERIAL_OPTIONS, STATUS_META, formatWeight, hueRank, matchesQuery, specHaystack } from '../labels';
import { lookOf } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import { InventoryFallback, type WallItem } from './InventoryFallback';
import { Button, Chip, IconButton, SearchField, Segmented, SeriesTag, TopBar, swatchBg } from './ui';

interface ColorWallViewProps {
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  lowStockThresholdG: number;
  selectedSpecId: string | null;
  onSelectSpec: (specId: string) => void;
  onQuickAdd: (specId: string) => void;
  onOpenPhoneModal: () => void;
  onGoToCatalog: () => void;
  onRestore: () => void;
  onList: () => void;
  onSeedSample: () => void;
  onConnectPrinter: () => void;
}

type StockFilter = 'active' | 'low' | 'all';

interface EyeDropperCtor {
  new (): { open: () => Promise<{ sRGBHex: string }> };
}

export const DETAIL_WIDTH = 432;
const MODE_KEY = 'bambuman.wallMode';
const STATUS_RANK = { in_ams: 0, opened: 1, unopened: 2, empty: 3 } as const;

// 切换页面后回到原来的位置
let lastFocus: string | null = null;

const MODES = [
  {
    value: 'flow' as const,
    label: (
      <>
        <GalleryHorizontal className="h-3.5 w-3.5" />
        流转
      </>
    ),
    title: '拨动浏览',
  },
  {
    value: 'wall' as const,
    label: (
      <>
        <LayoutGrid className="h-3.5 w-3.5" />
        色墙
      </>
    ),
    title: '一眼看全',
  },
  {
    value: 'list' as const,
    label: (
      <>
        <List className="h-3.5 w-3.5" />
        列表
      </>
    ),
    title: '按卷盘点和批量移动',
  },
];

const distanceTo = (hex: string, s: FilamentSpec) =>
  Math.min(
    colorDistanceLab(hex, s.colorHex),
    s.secondaryHex ? colorDistanceLab(hex, s.secondaryHex) : Infinity,
  );

export const ColorWallView: React.FC<ColorWallViewProps> = ({
  brands,
  specs,
  spools,
  lowStockThresholdG,
  selectedSpecId,
  onSelectSpec,
  onQuickAdd,
  onOpenPhoneModal,
  onGoToCatalog,
  onSeedSample,
  onList,
  onRestore,
  onConnectPrinter,
}) => {
  const detailOpen = selectedSpecId !== null;
  const [mode, setMode] = useState<SceneMode>(() =>
    localStorage.getItem(MODE_KEY) === 'wall' ? 'wall' : 'flow',
  );
  const [query, setQuery] = useState('');
  const [material, setMaterial] = useState('all');
  const [series, setSeries] = useState('all');
  const [brandId, setBrandId] = useState('all');
  const [stock, setStock] = useState<StockFilter>('active');
  const [target, setTarget] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(lastFocus);
  const [noGl, setNoGl] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const labelRefs = useRef(new Map<string, HTMLElement>());
  const sceneRef = useRef<SpoolScene | null>(null);
  const openRef = useRef(onSelectSpec);
  openRef.current = onSelectSpec;
  const followRef = useRef(false);
  followRef.current = detailOpen && mode === 'flow';

  const brandMap = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);

  const stocked = useMemo<WallItem[]>(() => {
    const bySpec = new Map<string, SpoolItem[]>();
    for (const sp of spools) {
      const list = bySpec.get(sp.specId);
      if (list) list.push(sp);
      else bySpec.set(sp.specId, [sp]);
    }
    const out: WallItem[] = [];
    for (const spec of specs) {
      const rolls = bySpec.get(spec.id);
      if (!rolls) continue;
      const active = rolls.filter((r) => r.status !== 'empty');
      const remainingG = active.reduce((n, r) => n + r.remainingG, 0);
      out.push({
        spec,
        brand: brandMap.get(spec.brandId),
        rolls: [...rolls].sort(
          // 与详情面板同序：最前面的 3D 料卷就是默认选中的那一卷
          (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.createdAt.localeCompare(b.createdAt),
        ),
        remainingG,
        low: active.length > 0 && remainingG <= lowStockThresholdG,
      });
    }
    return out.sort((a, b) => hueRank(a.spec.colorHex) - hueRank(b.spec.colorHex));
  }, [specs, spools, brandMap, lowStockThresholdG]);

  const materials = useMemo(() => {
    const has = new Set(stocked.map((i) => i.spec.material));
    return MATERIAL_OPTIONS.filter((m) => has.has(m));
  }, [stocked]);
  // 选中材质后再细分子系列：同是 PLA，也有 Basic / Matte / Lite
  const seriesList = useMemo(() => {
    if (material === 'all') return [];
    const n = new Map<string, number>();
    for (const i of stocked) {
      if (i.spec.material === material && i.rolls.some((r) => r.status !== 'empty')) {
        n.set(i.spec.series, (n.get(i.spec.series) ?? 0) + 1);
      }
    }
    return Array.from(n).sort((a, b) => b[1] - a[1]);
  }, [stocked, material]);
  const stockedBrands = useMemo(() => {
    const has = new Set(stocked.map((i) => i.spec.brandId));
    return brands.filter((b) => has.has(b.id));
  }, [stocked, brands]);
  const lowCount = stocked.filter((i) => i.low).length;

  const deferredQuery = useDeferredValue(query);
  const items = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = stocked
      .map((i) => (stock === 'all' ? i : { ...i, rolls: i.rolls.filter((r) => r.status !== 'empty') }))
      .filter((i) => {
        if (i.rolls.length === 0) return false;
        if (stock === 'low' && !i.low) return false;
        if (material !== 'all' && i.spec.material !== material) return false;
        if (series !== 'all' && i.spec.series !== series) return false;
        if (brandId !== 'all' && i.spec.brandId !== brandId) return false;
        if (!q) return true;
        return (
          matchesQuery(specHaystack(i.spec, `${i.brand?.name} ${i.brand?.shortName}`), q) ||
          i.rolls.some((r) => r.location.toLowerCase().includes(q))
        );
      });
    // 有目标色时，最接近的排在最前
    return target ? list.sort((a, b) => distanceTo(target, a.spec) - distanceTo(target, b.spec)) : list;
  }, [stocked, stock, material, series, brandId, deferredQuery, target]);

  const sceneSpecs = useMemo<SceneSpec[]>(
    () =>
      items.map(({ spec, rolls }) => ({
        id: spec.id,
        look: lookOf(spec),
        dim: target ? Math.max(0.3, Math.min(1, 1.25 - distanceTo(target, spec) / 80)) : 1,
        rolls: rolls.map((r) => ({
          id: r.id,
          fill: r.status === 'empty' ? 0 : r.remainingG / Math.max(1, r.initialWeightG),
          refill: r.format === 'refill',
        })),
      })),
    [items, target],
  );

  const isEmpty = spools.length === 0;

  const rememberFocus = useCallback((id: string | null, byUser: boolean) => {
    lastFocus = id;
    setFocusId(id);
    if (byUser && id && followRef.current) openRef.current(id);
  }, []);
  const focusColor = useCallback(
    (id: string, byUser = true) => {
      if (sceneRef.current) sceneRef.current.focusSpec(id, byUser);
      else rememberFocus(id, byUser);
    },
    [rememberFocus],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host || isEmpty || noGl) return;
    let scene: SpoolScene;
    try {
      scene = new SpoolScene(host, {
        onFocus: rememberFocus,
        onOpen: (id) => openRef.current(id),
      });
    } catch (err) {
      console.error('[ColorWall]', err);
      setNoGl(true);
      return;
    }
    sceneRef.current = scene;
    const lost = () => setNoGl(true);
    scene.canvas.addEventListener('webglcontextlost', lost);
    return () => {
      scene.canvas.removeEventListener('webglcontextlost', lost);
      sceneRef.current = null;
      scene.dispose();
    };
  }, [isEmpty, noGl, rememberFocus]);

  const insets = useMemo<SceneInsets>(() => {
    const right = detailOpen ? DETAIL_WIDTH : 0;
    if (mode === 'wall') return { top: 120, bottom: 20, left: 24, right: right + 24 };
    return { top: 100, bottom: 200, left: 0, right };
  }, [mode, detailOpen]);

  // 顺序有讲究：先定布局参数，再放入料卷，入场动画才会直接飞向正确位置
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.setInsets(insets);
    s.setMode(mode);
  }, [insets, mode, isEmpty, noGl]);

  useEffect(() => {
    sceneRef.current?.setSpecs(sceneSpecs, lastFocus);
  }, [sceneSpecs, isEmpty, noGl]);

  useEffect(() => {
    sceneRef.current?.setLabels(mode === 'wall' ? labelRefs.current : new Map());
  }, [mode, items, noGl]);

  const changeMode = useCallback((m: SceneMode) => {
    setMode(m);
    localStorage.setItem(MODE_KEY, m);
  }, []);

  const shown = items.find((i) => i.spec.id === focusId) ?? items[0];
  const activeColorRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (mode === 'flow') activeColorRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [shown?.spec.id, mode, detailOpen, items.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input,select,textarea,[role=dialog]') || document.querySelector('[role=dialog]'))
        return;
      const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (dir && detailOpen) {
        // 详情开着时，左右键直接切到相邻的颜色
        const next = items[items.findIndex((i) => i.spec.id === selectedSpecId) + dir];
        if (next) openRef.current(next.spec.id);
      } else if (dir && shown) {
        if (sceneRef.current) sceneRef.current.step(dir);
        else {
          const next = items[items.indexOf(shown) + dir];
          if (next) focusColor(next.spec.id);
        }
      } else if (e.key === 'Enter' && !detailOpen && shown && !el.closest('button,a'))
        openRef.current(shown.spec.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailOpen, items, selectedSpecId, shown, focusColor]);

  const selected = items.find((i) => i.spec.id === selectedSpecId);
  const hasSelection = selected !== undefined;
  // 反过来，从别处选中某款时料卷转过去
  useEffect(() => {
    sceneRef.current?.setSelected(selectedSpecId);
    if (selectedSpecId && hasSelection) focusColor(selectedSpecId, false);
    // 选中的颜色被删光又撤销回来时，也要重新对焦
  }, [selectedSpecId, hasSelection, isEmpty, noGl, focusColor]);

  const pickTarget = (hex: string) => {
    setTarget(hex.toUpperCase());
    changeMode('wall');
  };

  const pickFromScreen = async () => {
    const Ctor = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
    if (!Ctor) return;
    try {
      const res = await new Ctor().open();
      pickTarget(res.sRGBHex);
    } catch {
      // 用户按 Esc 取消
    }
  };

  const pickMaterial = (m: string) => {
    setMaterial(m);
    setSeries('all');
  };

  const totalG = items.reduce((n, i) => n + i.remainingG, 0);
  const totalRolls = items.reduce((n, i) => n + i.rolls.length, 0);
  const filtered =
    query !== '' || material !== 'all' || series !== 'all' || brandId !== 'all' || stock !== 'active';
  const clearFilters = () => {
    setQuery('');
    setMaterial('all');
    setSeries('all');
    setBrandId('all');
    setStock('active');
  };

  if (isEmpty) {
    return (
      <div key="empty" className="flex h-full flex-col">
        <div className="app-drag h-12 shrink-0" />
        <div className="flex flex-1 flex-col items-center justify-center pb-16 text-center">
          <div aria-hidden className="flex items-end -space-x-5">
            {['#e2e2df', '#14C65A', '#45484c'].map((hex, i) => (
              <div key={hex} className="a-rise" style={{ animationDelay: `${i * 70}ms` }}>
                <SpoolGlyph hex={hex} size={i === 1 ? 114 : 86} fill={1} />
              </div>
            ))}
          </div>
          <h2 className="mt-9 text-2xl font-semibold">把第一卷耗材放上来</h2>
          <p className="mt-2 text-[13px] text-dim">库存可离线使用，连接手机或打印机时才需要局域网。</p>
          <div className="mt-6 flex gap-2.5">
            <Button kind="primary" onClick={onGoToCatalog}>
              挑颜色入库
            </Button>
            <Button onClick={onOpenPhoneModal}>
              <Smartphone className="h-4 w-4" />
              手机扫标签
            </Button>
            <Button onClick={onConnectPrinter}>
              <Printer className="h-4 w-4" />
              连接打印机
            </Button>
          </div>
          <div className="mt-3 flex gap-2">
            <Button kind="ghost" onClick={onRestore}>
              从备份恢复
            </Button>
            {brandMap.has('bambu-lab') && (
              <Button kind="ghost" onClick={onSeedSample}>
                先看示例
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div key="stage" className="relative h-full overflow-hidden">
      <div className={`absolute inset-0 ${mode === 'wall' ? 'wall-mask' : ''}`}>
        <div
          ref={hostRef}
          className="inventory-stage absolute inset-0 touch-none"
          aria-hidden={noGl || !shown}
          tabIndex={!noGl && shown ? 0 : undefined}
          role="region"
          aria-label="耗材料卷展示区"
          aria-describedby="stock-controls stock-current"
          aria-keyshortcuts="ArrowLeft ArrowRight Enter"
        />
        <span className="sr-only" id="stock-controls">
          按左右方向键切换颜色，按回车键查看料卷详情。也可在列表中逐卷盘点。
        </span>
        <span className="sr-only" id="stock-current" role="status" aria-atomic="true">
          {shown &&
            [
              shown.brand?.shortName,
              shown.spec.series,
              shown.spec.colorName,
              shown.rolls.length + ' 卷',
              formatWeight(shown.remainingG),
            ].join('，')}
        </span>

        {/* 色墙模式的名称标签，跟随料卷移动 */}
        {mode === 'wall' && !noGl && (
          <div
            className="wall-labels a-fade pointer-events-none absolute inset-0 overflow-hidden"
            style={{ animationDelay: '300ms' }}
          >
            {items.map((i) => (
              <div
                key={i.spec.id}
                data-focused={i === shown ? 'true' : undefined}
                ref={(el) => {
                  if (el) labelRefs.current.set(i.spec.id, el);
                  else labelRefs.current.delete(i.spec.id);
                }}
                className="absolute left-0 top-0 flex flex-col items-center text-center transition-opacity duration-300"
              >
                <div className="max-w-full truncate text-sm font-medium">{i.spec.colorName}</div>
                <div className="max-w-full truncate text-xs text-dim">
                  {i.spec.brandId !== 'bambu-lab' && i.brand && i.brand.shortName + ' '}
                  {i.spec.series}
                  {i.spec.colorCode && <span className="ml-1.5 font-mono">{i.spec.colorCode}</span>}
                </div>
                <div className={`num text-[13px] ${i.low ? 'text-warn' : 'text-fg'}`}>
                  {i.rolls.length} 卷 · {formatWeight(i.remainingG)}
                </div>
                {target && (
                  <div className="num mt-0.5 text-xs text-accent">
                    {colorDistanceLabel(distanceTo(target, i.spec))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {noGl && shown && (
        <InventoryFallback
          right={detailOpen ? DETAIL_WIDTH : 0}
          mode={mode}
          items={items}
          shown={shown}
          target={target}
          distanceTo={distanceTo}
          focus={focusColor}
          open={onSelectSpec}
          retry={() => setNoGl(false)}
        />
      )}

      {/* 顶部控制 */}
      <div className="absolute inset-x-0 top-0" style={{ right: detailOpen ? DETAIL_WIDTH : 0 }}>
        <TopBar
          title="库存"
          meta={detailOpen ? undefined : `${items.length} 款 · ${totalRolls} 卷 · ${formatWeight(totalG)}`}
        >
          {!detailOpen && (
            <SearchField value={query} onChange={setQuery} placeholder="颜色、色号、位置" className="w-44" />
          )}
          <div className="flex items-center rounded-md bg-white/6">
            <IconButton label="屏幕取色" onClick={() => void pickFromScreen()}>
              <Pipette className="h-4 w-4" />
            </IconButton>
            <input
              type="color"
              aria-label="目标颜色"
              title={target ? colorDistanceHint : '目标颜色'}
              value={target ?? '#14C65A'}
              onChange={(e) => pickTarget(e.target.value)}
              className="inventory-color mr-1 h-7 w-7"
            />
            {target && (
              <IconButton label="清除目标色" onClick={() => setTarget(null)}>
                <X className="h-4 w-4" />
              </IconButton>
            )}
          </div>
          <Segmented<SceneMode | 'list'>
            label="浏览方式"
            value={mode}
            options={MODES}
            onChange={(next) => (next === 'list' ? onList() : changeMode(next))}
          />
          {!detailOpen && (
            <Button kind="primary" onClick={onGoToCatalog}>
              <Plus size={15} />
              选款入库
            </Button>
          )}
        </TopBar>
        <div className="no-bar relative z-10 flex items-center gap-1.5 overflow-x-auto px-6">
          <Chip active={material === 'all'} onClick={() => pickMaterial('all')}>
            全部
          </Chip>
          {materials.map((m) => (
            <Chip key={m} active={material === m} onClick={() => pickMaterial(material === m ? 'all' : m)}>
              {m === 'Support' ? '支撑' : m}
            </Chip>
          ))}
          {seriesList.length > 1 && (
            <span className="a-fade flex shrink-0 items-center gap-1.5 border-l border-line-2 pl-2">
              {seriesList.map(([name, n]) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={series === name}
                  onClick={() => setSeries(series === name ? 'all' : name)}
                  className={`h-7 whitespace-nowrap rounded-md px-2 text-xs transition ${
                    series === name ? 'font-medium text-accent' : 'text-dim hover:text-fg'
                  }`}
                >
                  {name.replace(new RegExp(`^${material}[\\s-]*`), '') || name}{' '}
                  <span className="num text-dim">{n}</span>
                </button>
              ))}
            </span>
          )}
          {stockedBrands.length > 1 && <span className="mx-1.5 h-4 w-px shrink-0 bg-line-2" />}
          {stockedBrands.length > 1 &&
            stockedBrands.map((b) => (
              <Chip
                key={b.id}
                active={brandId === b.id}
                onClick={() => setBrandId(brandId === b.id ? 'all' : b.id)}
              >
                {b.shortName}
              </Chip>
            ))}
          <span className="mx-1.5 h-4 w-px shrink-0 bg-line-2" />
          <Chip
            title={'同款在库总余量不超过 ' + lowStockThresholdG + ' g'}
            active={stock === 'low'}
            onClick={() => setStock(stock === 'low' ? 'active' : 'low')}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${lowCount > 0 ? 'bg-warn' : 'bg-faint'}`} />
            快用完 {lowCount}
          </Chip>
          <Chip active={stock === 'all'} onClick={() => setStock(stock === 'all' ? 'active' : 'all')}>
            含空盘
          </Chip>
        </div>
      </div>

      {items.length === 0 && (
        <div
          className="a-fade absolute inset-x-0 bottom-0 top-28 flex flex-col items-center justify-center gap-4"
          style={{ right: detailOpen ? DETAIL_WIDTH : 0 }}
        >
          <p className="text-sm text-dim">{filtered ? '没有符合条件的耗材' : '所有耗材都用完了'}</p>
          {filtered && <Button onClick={clearFilters}>清除筛选</Button>}
        </div>
      )}

      {/* 流转模式底部：当前料卷 + 全部颜色的色带 */}
      {mode === 'flow' && shown && (
        <div
          className="pointer-events-none absolute bottom-0 left-0 px-6 pb-5 transition-[right] duration-300"
          style={{ right: detailOpen ? DETAIL_WIDTH : 0 }}
        >
          <div className="mb-3 flex items-end justify-between gap-4">
            {shown.spec.id === selectedSpecId ? (
              <div className="text-sm text-dim">同款合计</div>
            ) : (
              <button
                type="button"
                onClick={() => onSelectSpec(shown.spec.id)}
                className="pointer-events-auto min-w-0 rounded text-left"
                title="查看和修改每卷余量"
              >
                <span className="block truncate text-[32px] font-semibold leading-tight hover:underline">
                  {shown.spec.colorName}
                </span>
                <span className="mt-1 flex items-center gap-2.5 text-sm text-dim">
                  <span>{shown.brand?.shortName}</span>
                  <SeriesTag spec={shown.spec} className="text-sm!" />
                  {shown.spec.colorCode && (
                    <span className="font-mono text-[13px]">{shown.spec.colorCode}</span>
                  )}
                  <span className="shrink-0">{shown.spec.diameterMm ?? 1.75} mm</span>
                </span>
              </button>
            )}
            <div key={`r-${shown.spec.id}`} className="pointer-events-auto flex shrink-0 items-end gap-4">
              <div className="flex items-end gap-1.5" role="group" aria-label="每卷余量">
                {shown.rolls.slice(0, 10).map((r) => (
                  <span
                    key={r.id}
                    title={`${r.location}，${formatWeight(r.remainingG)}，${STATUS_META[r.status].label}`}
                    className="relative h-10 w-2.5 overflow-hidden rounded-[3px] bg-white/10"
                  >
                    <span className="sr-only">
                      {r.location}，{formatWeight(r.remainingG)}，{STATUS_META[r.status].label}
                    </span>
                    <span
                      className="absolute inset-x-0 bottom-0 transition-[height] duration-500"
                      style={{
                        height: `${(r.remainingG / Math.max(1, r.initialWeightG)) * 100}%`,
                        backgroundColor: STATUS_META[r.status].color,
                      }}
                    />
                  </span>
                ))}
              </div>
              <div className="text-right">
                <div className={`num text-3xl font-semibold leading-none ${shown.low ? 'text-warn' : ''}`}>
                  {formatWeight(shown.remainingG)}
                </div>
                <div className="num mt-1.5 text-[13px] text-dim">{shown.rolls.length} 卷</div>
              </div>
              <Button onClick={() => onQuickAdd(shown.spec.id)} title="按默认位置入库一卷带料盘耗材">
                <Plus className="h-4 w-4" />
                带料盘 1 卷
              </Button>
            </div>
          </div>
          <div className="pointer-events-auto flex h-10 items-end gap-[3px] overflow-x-auto no-bar">
            {items.map((i) => {
              const on = i.spec.id === shown.spec.id;
              return (
                <button
                  key={i.spec.id}
                  type="button"
                  ref={on ? activeColorRef : undefined}
                  aria-pressed={on}
                  aria-label={`${i.spec.colorName}，${i.spec.series}，${formatWeight(i.remainingG)}`}
                  title={`${i.spec.colorName}  ${formatWeight(i.remainingG)}`}
                  onClick={() => focusColor(i.spec.id)}
                  className={`min-w-6 rounded-[3px] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.16)] transition-all duration-300 ease-out-soft hover:h-7 ${
                    on ? 'h-9' : 'h-6'
                  }`}
                  style={{
                    flexGrow: Math.max(300, i.remainingG) * (on ? 1.5 : 1),
                    flexBasis: 0,
                    ...swatchBg(lookOf(i.spec)),
                  }}
                />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
