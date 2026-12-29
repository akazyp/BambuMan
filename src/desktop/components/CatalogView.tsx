import { productLabels } from '@shared/productLabels';
import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Flame, Info, List, Plus, SquareStack, Trash2 } from 'lucide-react';
import { COLOR_FAMILIES, getColorFamily } from '@shared/colorUtils';
import type { Brand, ColorFamily, FilamentSpec, MaterialType, SpoolFormat } from '@shared/types';
import {
  FINISH_LABEL,
  MATERIAL_OPTIONS,
  brandsWithSpecs,
  hueRank,
  loadBrandOrder,
  matchesQuery,
  saveBrandOrder,
  seriesRank,
  specHaystack,
} from '../labels';
import { lookOf } from '../look';
import { AddRolls } from './AddRolls';
import { BrandTabs } from './BrandTabs';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, Chip, ConfirmButton, IconButton, SearchField, Swatch, TopBar } from './ui';

import { BrandSettings, type BrandSettingsProps } from './BrandSettings';

interface CatalogViewProps extends Omit<BrandSettingsProps, 'onViewColors'> {
  notifications: React.ReactNode;
  locations: string[];
  defaultLocation: string;
  onAdd: (specId: string, format: SpoolFormat, count: number, location: string) => void;
  onSelectSpec: (specId: string) => void;
  onEditSpec: (spec: FilamentSpec) => void;
  onOpenAddSpec: () => void;
  onDeleteSpec: (id: string) => void;
}

/** 上次看的品牌和材质；第一次打开看拓竹 PLA */
const FILTER_KEY = 'catalog.filter';
const loadFilter = (): { brand: string; material: string } => {
  try {
    const v = JSON.parse(localStorage.getItem(FILTER_KEY) ?? '') as { brand?: unknown; material?: unknown };
    if (typeof v.brand === 'string' && typeof v.material === 'string')
      return { brand: v.brand, material: v.material };
  } catch {
    // 没存过或格式不对，用默认值
  }
  return { brand: 'bambu-lab', material: 'PLA' };
};

const materialLabel = (m: MaterialType) => (m === 'Support' ? '支撑' : m === 'Other' ? '其他' : m);

interface SeriesRow {
  key: string;
  /** 一组的第一行带标题，如 “三绿 PETG” */
  heading?: string;
  series: string;
  brand?: Brand;
  specs: FilamentSpec[];
}

/** 色带主体单独 memo：悬停只更新右侧预览，不会重绘几百个色片 */
const SeriesRows = React.memo<{
  rows: SeriesRow[];
  named: boolean;
  owned: Map<string, number>;
  selectedId: string | null;
  onHover: (id: string | null) => void;
  onPick: (id: string) => void;
}>(({ rows, named, owned, selectedId, onHover, onPick }) => {
  const idOf = (e: React.SyntheticEvent) =>
    (e.target as HTMLElement).closest<HTMLElement>('[data-spec]')?.dataset.spec ?? null;
  return (
    <div
      onMouseOver={(e) => {
        const id = idOf(e);
        if (id) onHover(id);
      }}
      onMouseLeave={() => onHover(null)}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) onHover(idOf(e));
      }}
      onBlur={() => onHover(null)}
      onClick={(e) => {
        const id = idOf(e);
        if (id) onPick(id);
      }}
    >
      {rows.map((row) => (
        <React.Fragment key={row.key}>
          {row.heading && (
            <h2 className="mb-1 mt-5 border-b border-line pb-2 text-[15px] font-semibold first:mt-0">
              {row.heading}
            </h2>
          )}
          <section className="flex gap-4 py-3">
            <div className="w-28 shrink-0 break-words pt-1.5 max-[1140px]:w-24">
              <div className="text-[13px] font-medium leading-snug">{row.series}</div>
              <div className="num mt-0.5 text-xs text-faint">{row.specs.length} 色</div>
            </div>
            <div
              className={
                named
                  ? 'grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(162px,1fr))] gap-2'
                  : 'flex flex-1 flex-wrap gap-y-2'
              }
            >
              {row.specs.map((s) => {
                const n = owned.get(s.id) ?? 0;
                return (
                  <button
                    key={s.id}
                    type="button"
                    data-spec={s.id}
                    aria-label={`${s.series} ${s.colorName}${s.colorCode ? ' ' + s.colorCode : ''}${n ? `，已有 ${n} 卷` : ''}`}
                    aria-pressed={selectedId === s.id}
                    title={`${s.series} · ${s.colorName} ${s.colorCode ?? ''}`}
                    className={
                      named
                        ? 'catalog-chip relative flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/5 aria-pressed:bg-white/10'
                        : 'catalog-chip relative h-12 w-9 px-0.5'
                    }
                  >
                    <Swatch
                      {...lookOf(s)}
                      className={`${named ? 'h-9 w-8 shrink-0' : 'h-full w-full'} rounded-[4px] ${selectedId === s.id ? 'outline-2 outline-offset-1 outline-fg' : ''}`}
                    />
                    {named && (
                      <span className="min-w-0">
                        <span className="block truncate text-[13px]">{s.colorName}</span>
                        <span className="num block truncate text-xs text-dim">
                          {s.colorCode || s.colorHex}
                          {n > 0 && ' · ' + n + ' 卷'}
                        </span>
                      </span>
                    )}
                    {!named && n > 0 && (
                      <span className="num absolute -bottom-0.5 left-1/2 flex h-4 min-w-4 -translate-x-1/2 items-center justify-center rounded-full bg-fg px-1 text-[10px] font-semibold text-stage">
                        {n}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        </React.Fragment>
      ))}
    </div>
  );
});
SeriesRows.displayName = 'SeriesRows';

export const CatalogView: React.FC<CatalogViewProps> = ({
  brands,
  specs,
  spools,
  notifications,
  locations,
  defaultLocation,
  onAdd,
  onSelectSpec,
  onEditSpec,
  onOpenAddSpec,
  onDeleteSpec,
  ...management
}) => {
  const [managing, setManaging] = useState(false);
  const [named, setNamed] = useState(() => localStorage.getItem('catalog.showNames') === 'true');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(loadFilter);
  const [family, setFamily] = useState<ColorFamily | null>(null);
  const [ownedOnly, setOwnedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const brandMap = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const owned = useMemo(() => {
    const m = new Map<string, number>();
    for (const sp of spools) if (sp.status !== 'empty') m.set(sp.specId, (m.get(sp.specId) ?? 0) + 1);
    return m;
  }, [spools]);

  const [brandOrder, setBrandOrder] = useState(loadBrandOrder);
  const usedBrands = useMemo(
    () => brandsWithSpecs(brands, specs, owned, brandOrder),
    [brands, specs, owned, brandOrder],
  );
  // 品牌被删掉时退回全部，不会停在空页面
  const brandId =
    filter.brand === 'all' || usedBrands.some((b) => b.id === filter.brand) ? filter.brand : 'all';
  const materials = useMemo(() => {
    const n = new Map<MaterialType, number>();
    for (const s of specs)
      if (brandId === 'all' || s.brandId === brandId) n.set(s.material, (n.get(s.material) ?? 0) + 1);
    return MATERIAL_OPTIONS.flatMap((m) => (n.has(m) ? [{ m, n: n.get(m)! }] : []));
  }, [specs, brandId]);
  const material = materials.some((x) => x.m === filter.material) ? filter.material : 'all';
  useEffect(() => localStorage.setItem(FILTER_KEY, JSON.stringify(filter)), [filter]);

  const deferred = useDeferredValue(query);
  const searching = deferred.trim() !== '';
  const rows = useMemo<SeriesRow[]>(() => {
    const q = deferred.trim().toLowerCase();
    const brandIndex = new Map(usedBrands.map((b, i) => [b.id, i]));
    const map = new Map<string, SeriesRow>();
    for (const s of specs) {
      // 搜索时不受筛选限制，跨品牌、跨材质找
      if (!q) {
        if (brandId !== 'all' && s.brandId !== brandId) continue;
        if (material !== 'all' && s.material !== material) continue;
        if (ownedOnly && !owned.has(s.id)) continue;
        if (family && getColorFamily(s.colorHex) !== family) continue;
      }
      const brand = brandMap.get(s.brandId);
      if (q && !matchesQuery(specHaystack(s, `${brand?.name} ${brand?.shortName}`), q)) continue;
      const key = `${s.brandId}|${s.series}`;
      const row = map.get(key);
      if (row) row.specs.push(s);
      else map.set(key, { key, series: s.series, brand, specs: [s] });
    }
    const list = Array.from(map.values());
    for (const r of list) r.specs.sort((a, b) => hueRank(a.colorHex) - hueRank(b.colorHex));
    list.sort((a, b) => {
      const [x, y] = [a.specs[0], b.specs[0]];
      return (
        (brandIndex.get(x.brandId) ?? 99) - (brandIndex.get(y.brandId) ?? 99) ||
        MATERIAL_OPTIONS.indexOf(x.material) - MATERIAL_OPTIONS.indexOf(y.material) ||
        seriesRank(x) - seriesRank(y)
      );
    });
    if (q || brandId === 'all' || material === 'all') {
      let last = '';
      for (const r of list) {
        const m = materialLabel(r.specs[0].material);
        const h = q || brandId === 'all' ? `${r.brand?.shortName ?? ''} ${m}` : m;
        if (h !== last) r.heading = h;
        last = h;
      }
    }
    return list;
  }, [specs, brandId, material, ownedOnly, family, owned, deferred, brandMap, usedBrands]);

  // 输入完整色号时直接选中
  useEffect(() => {
    const code = query.trim();
    if (!/^\d{5}$/.test(code)) return;
    const hits = specs.filter((s) => s.colorCode === code);
    const hit = hits.length === 1 ? hits[0] : undefined;
    if (hit) setSelectedId(hit.id);
  }, [query, specs]);

  // 无论是搜索还是筛选，预览和写入都限定在当前色片中。
  const visible = useMemo(
    () => new Map(rows.flatMap((row) => row.specs.map((s) => [s.id, s] as const))),
    [rows],
  );
  const picked = visible.get(selectedId ?? '') ?? rows[0]?.specs[0];
  const shown = visible.get(hoverId ?? '') ?? picked;
  const shownBrand = shown ? brandMap.get(shown.brandId) : undefined;
  const pickedOwned = picked ? (owned.get(picked.id) ?? 0) : 0;

  // 换品牌或材质后，右侧跟着显示新列表里的颜色
  const changeFilter = (patch: Partial<typeof filter>) => {
    setFilter((f) => ({ ...f, ...patch }));
    setSelectedId(null);
    setHoverId(null);
  };
  const pick = useCallback((id: string) => setSelectedId(id), []);
  const total = rows.reduce((n, r) => n + r.specs.length, 0);

  if (managing)
    return (
      <div className="flex h-full flex-col">
        <TopBar title="品牌管理">
          <Button onClick={() => setManaging(false)}>
            <ArrowLeft className="size-4" />
            返回色卡
          </Button>
        </TopBar>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-12">
          <div className="mx-auto max-w-[960px]">
            <BrandSettings
              {...management}
              brands={brands}
              specs={specs}
              spools={spools}
              onViewColors={(brand) => {
                changeFilter({ brand, material: 'all' });
                setOwnedOnly(false);
                setFamily(null);
                setQuery('');
                setManaging(false);
              }}
            />
          </div>
        </div>
        {notifications}
      </div>
    );

  return (
    <div className="flex h-full overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar title="品牌" meta={searching ? undefined : `${total} 色`}>
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="搜品牌、颜色、色号或条码"
            className="w-64 max-[1120px]:w-48"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && rows[0]) setSelectedId(rows[0].specs[0].id);
            }}
          />
          <IconButton
            label="显示色名和色号"
            active={named}
            aria-pressed={named}
            onClick={() => {
              setNamed(!named);
              localStorage.setItem('catalog.showNames', String(!named));
            }}
          >
            <List className="size-4" />
          </IconButton>
          <Button onClick={() => setManaging(true)}>品牌管理</Button>
          <Button onClick={onOpenAddSpec}>
            <Plus className="h-4 w-4" />
            自定义颜色
          </Button>
        </TopBar>
        {searching ? (
          <div className="flex h-12 shrink-0 items-center gap-2 px-6 text-[13px] text-dim">
            全品牌匹配 {total} 色
            <Button kind="ghost" onClick={() => setQuery('')}>
              清空搜索
            </Button>
          </div>
        ) : (
          <div className="mb-2 shrink-0 border-b border-line px-6 pb-2">
            <BrandTabs
              brands={usedBrands}
              value={brandId}
              onChange={(brand) => changeFilter({ brand })}
              onReorder={(ids) => {
                saveBrandOrder(ids);
                setBrandOrder(ids);
              }}
            />
            <div className="mt-1 flex items-start gap-x-3">
              <div
                className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5"
                role="group"
                aria-label="材质"
              >
                {materials.length > 1 && (
                  <Chip active={material === 'all'} onClick={() => changeFilter({ material: 'all' })}>
                    全部
                  </Chip>
                )}
                {materials.map(({ m, n }) => (
                  <Chip key={m} active={material === m} onClick={() => changeFilter({ material: m })}>
                    {materialLabel(m)}
                    <span className="num text-faint max-[1120px]:hidden">{n}</span>
                  </Chip>
                ))}
              </div>
              <div
                className="ml-auto flex shrink-0 items-center gap-1 border-l border-line pl-3"
                role="group"
                aria-label="色系"
              >
                {COLOR_FAMILIES.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    title={`只看${c.label}`}
                    aria-label={`只看${c.label}`}
                    aria-pressed={family === c.label}
                    onClick={() => setFamily(family === c.label ? null : c.label)}
                    className={`flex h-6 w-6 items-center justify-center rounded-full transition hover:scale-110 ${
                      family === c.label ? 'outline-2 outline-fg' : family ? 'opacity-45' : ''
                    }`}
                  >
                    <span
                      className="h-4 w-4 rounded-full ring-1 ring-white/15"
                      style={{
                        background:
                          c.label === '白/灰/黑'
                            ? 'linear-gradient(135deg, #fff 45%, #55585f 55%)'
                            : c.dotHex,
                      }}
                    />
                  </button>
                ))}
                <Chip className="ml-2" active={ownedOnly} onClick={() => setOwnedOnly((v) => !v)}>
                  只看已有
                </Chip>
              </div>
            </div>
          </div>
        )}
        <div data-catalog-grid className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-1">
          {rows.length > 0 ? (
            <SeriesRows
              rows={rows}
              named={named}
              owned={owned}
              selectedId={picked?.id ?? null}
              onHover={setHoverId}
              onPick={pick}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-dim">
              没有匹配的颜色
              {searching ? (
                <Button onClick={onOpenAddSpec}>
                  <Plus className="h-4 w-4" />
                  新建颜色
                </Button>
              ) : (
                <Button
                  onClick={() => {
                    setFamily(null);
                    setOwnedOnly(false);
                    changeFilter({ material: 'all' });
                  }}
                >
                  清除筛选
                </Button>
              )}
            </div>
          )}
        </div>
        {notifications}
      </div>

      {shown && picked && (
        <aside className="relative flex w-[300px] bg-panel shrink-0 flex-col border-l border-line">
          <div className="app-drag flex h-10 shrink-0 items-end justify-center text-xs text-dim">
            {shown.id !== picked.id && '预览中，点选色卡后可入库'}
          </div>
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-3">
            <SpoolGlyph {...lookOf(shown)} size={208} className="mt-auto shrink-0" />
            <div className="mb-auto mt-8 text-center">
              <div className="text-2xl font-semibold leading-tight">
                {shown.isBuiltin || shown.id !== picked.id ? (
                  shown.colorName
                ) : (
                  <button
                    type="button"
                    className="editable-value break-all text-inherit"
                    title="编辑规格"
                    aria-label={`编辑规格 ${shown.colorName}`}
                    onClick={() => onEditSpec(shown)}
                  >
                    {shown.colorName}
                  </button>
                )}
              </div>
              {shown.colorNameEn && shown.colorNameEn !== shown.colorName && (
                <div className="mt-1 text-[13px] text-dim">{shown.colorNameEn}</div>
              )}
              <div className="selectable mt-2.5 text-[13px] text-dim">
                {shownBrand?.shortName} {shown.series}
                {shown.finish && shown.finish !== 'glossy' && `，${FINISH_LABEL[shown.finish]}`}
              </div>
              <div className="selectable mt-1 flex flex-wrap justify-center gap-x-3 font-mono text-[13px] text-dim">
                <span>{shown.diameterMm ?? 1.75} mm</span>
                <span>{shown.netWeightG} g</span>
                {shown.colorCode && <span className="text-fg">{shown.colorCode}</span>}
                <span>{shown.colorHex}</span>
              </div>
              {shown.product && (
                <div className="selectable mt-1 break-all text-[13px] text-dim">
                  {productLabels(shown.product, shown.colorCode).map((label) => (
                    <div key={label}>{label}</div>
                  ))}
                  {shown.product.barcode && <div>条码 {shown.product.barcode}</div>}
                  <div>AMS · {shown.product.amsStatus}</div>
                </div>
              )}
              {shown.extra?.colorRef && <div className="mt-1 text-xs text-faint">色值仅供参考</div>}
              <div className="mt-3.5 flex justify-center gap-4 text-[13px] text-dim">
                {shown.tempNozzle && (
                  <span className="inline-flex items-center gap-1.5" title="喷嘴温度">
                    <Flame className="h-3.5 w-3.5 text-[#ff8a4c]" />
                    {shown.tempNozzle}
                  </span>
                )}
                {shown.tempBed && (
                  <span className="inline-flex items-center gap-1.5" title="热床温度">
                    <SquareStack className="h-3.5 w-3.5 text-[#ffb14c]" />
                    {shown.tempBed}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="shrink-0 space-y-2 border-t border-line px-5 py-4">
            <div className="flex h-[34px] items-center justify-between text-[13px]">
              <span
                className="min-w-0 truncate pr-2 text-[13px]"
                title={picked.series + ' · ' + picked.colorName}
                data-selected-color={picked.id}
              >
                已选 {picked.colorName}
              </span>
              <span className={pickedOwned ? 'shrink-0 text-fg' : 'shrink-0 text-dim'}>
                {pickedOwned ? `已有 ${pickedOwned} 卷` : '未入库'}
              </span>
              <div className="flex">
                {!picked.isBuiltin && pickedOwned === 0 && (
                  <ConfirmButton
                    label="删除规格"
                    icon={<Trash2 className="h-4 w-4" />}
                    onConfirm={() => onDeleteSpec(picked.id)}
                  />
                )}
                <IconButton label="查看详情" onClick={() => onSelectSpec(picked.id)}>
                  <Info className="h-4 w-4" />
                </IconButton>
              </div>
            </div>
            <AddRolls
              look={lookOf(picked)}
              locations={locations}
              defaultLocation={defaultLocation}
              onAdd={(f, n, loc) => onAdd(picked.id, f, n, loc)}
            />
          </div>
        </aside>
      )}
    </div>
  );
};
