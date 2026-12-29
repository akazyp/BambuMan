import React, { useDeferredValue, useMemo, useState } from 'react';
import { colorDistanceLab, colorDistanceHint, colorDistanceLabel } from '@shared/colorUtils';
import type { Brand, FilamentSpec } from '@shared/types';
import {
  MATERIAL_OPTIONS,
  brandsWithSpecs,
  hueRank,
  matchesQuery,
  seriesRank,
  specHaystack,
} from '../labels';
import { lookOf } from '../look';
import { Chip, SearchField, Swatch } from './ui';

interface SpecPickerProps {
  specs: FilamentSpec[];
  brands: Brand[];
  selectedId?: string;
  onSelect: (spec: FilamentSpec) => void;
  /** 传入后按与该颜色的接近程度排序 */
  similarTo?: string;
  initialMaterial?: string;
  /** 目录很大，默认只列一个品牌；搜索时跨品牌 */
  initialBrand?: string;
  owned?: Map<string, number>;
  height?: number;
}

const LIMIT = 400;

/** 通用选色器：看颜色挑，而不是读列表 */
export const SpecPicker: React.FC<SpecPickerProps> = ({
  specs,
  brands,
  selectedId,
  onSelect,
  similarTo,
  initialMaterial = 'all',
  initialBrand = 'bambu-lab',
  owned,
  height = 232,
}) => {
  const [query, setQuery] = useState('');
  const [material, setMaterial] = useState(initialMaterial);
  const usedBrands = useMemo(() => brandsWithSpecs(brands, specs, owned), [brands, specs, owned]);
  const [brandId, setBrandId] = useState(() =>
    specs.length > LIMIT && specs.some((s) => s.brandId === initialBrand) ? initialBrand : 'all',
  );
  const [hoverId, setHoverId] = useState<string | null>(null);
  const deferred = useDeferredValue(query);

  const brandMap = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const specMap = useMemo(() => new Map(specs.map((s) => [s.id, s])), [specs]);
  const materials = useMemo(() => {
    const has = new Set(
      specs.filter((s) => brandId === 'all' || s.brandId === brandId).map((s) => s.material),
    );
    return MATERIAL_OPTIONS.filter((m) => has.has(m));
  }, [specs, brandId]);

  const groups = useMemo(() => {
    const q = deferred.trim().toLowerCase();
    const list = specs.filter((s) => {
      // 搜索时跨材质，避免输了色号却因筛选看不到
      if (q) {
        const b = brandMap.get(s.brandId);
        return matchesQuery(specHaystack(s, `${b?.name} ${b?.shortName}`), q);
      }
      return (brandId === 'all' || s.brandId === brandId) && (material === 'all' || s.material === material);
    });
    if (!similarTo) list.sort((a, b) => seriesRank(a) - seriesRank(b));
    if (similarTo) {
      return [
        {
          name: '',
          items: list
            .map((s) => ({ s, d: colorDistanceLab(similarTo, s.colorHex) }))
            .sort((a, b) => a.d - b.d)
            .slice(0, LIMIT)
            .map((x) => x.s),
        },
      ];
    }
    const map = new Map<string, FilamentSpec[]>();
    for (const s of list) {
      const name =
        s.brandId === 'bambu-lab' ? s.series : `${brandMap.get(s.brandId)?.shortName ?? ''} ${s.series}`;
      const g = map.get(name);
      if (g) g.push(s);
      else map.set(name, [s]);
    }
    const byHue = (a: FilamentSpec, b: FilamentSpec) => hueRank(a.colorHex) - hueRank(b.colorHex);
    const mine = q || !owned ? [] : list.filter((s) => (owned.get(s.id) ?? 0) > 0).sort(byHue);
    return [
      ...(mine.length > 0 ? [{ name: '已有的颜色', items: mine }] : []),
      ...Array.from(map, ([name, items]) => ({ name, items: items.sort(byHue) })),
    ];
  }, [specs, deferred, material, brandId, similarTo, brandMap, owned]);

  const handleQuery = (v: string) => {
    setQuery(v);
    const code = v.trim();
    if (/^\d{5}$/.test(code)) {
      const hits = specs.filter((s) => s.colorCode === code);
      const hit = hits.length === 1 ? hits[0] : undefined;
      if (hit) onSelect(hit);
    }
  };

  const shown = specMap.get(hoverId ?? '') ?? specMap.get(selectedId ?? '');
  const empty = groups.every((g) => g.items.length === 0);

  return (
    <div>
      <SearchField
        value={query}
        onChange={handleQuery}
        placeholder="搜色号或颜色名"
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const first = groups.find((g) => g.items.length > 0)?.items[0];
            // 第一次回车选中，已经选中时再回车就交给表单提交
            if (query.trim() && groups.some((g) => g.items.some((x) => x.id === selectedId))) return;
            e.preventDefault();
            if (first && query.trim()) onSelect(first);
          }
        }}
      />
      {usedBrands.length > 1 && !query && (
        <div className="mt-2.5 flex flex-wrap gap-1">
          {usedBrands.map((b) => (
            <Chip
              key={b.id}
              active={brandId === b.id}
              onClick={() => {
                setBrandId(b.id);
                if (!specs.some((s) => s.brandId === b.id && s.material === material)) setMaterial('all');
              }}
            >
              {b.shortName}
            </Chip>
          ))}
          <Chip active={brandId === 'all'} onClick={() => setBrandId('all')}>
            全部品牌
          </Chip>
        </div>
      )}
      {materials.length > 1 && !query && (
        <div className="mt-2 flex flex-wrap gap-1">
          <Chip active={material === 'all'} onClick={() => setMaterial('all')}>
            全部材质
          </Chip>
          {materials.map((m) => (
            <Chip key={m} active={material === m} onClick={() => setMaterial(material === m ? 'all' : m)}>
              {m === 'Support' ? '支撑' : m}
            </Chip>
          ))}
        </div>
      )}
      <div
        className="mt-3 overflow-y-auto rounded-lg bg-stage p-3"
        style={{ height }}
        onMouseOver={(e) =>
          setHoverId((e.target as HTMLElement).closest<HTMLElement>('[data-spec]')?.dataset.spec ?? null)
        }
        onMouseLeave={() => setHoverId(null)}
      >
        {empty && <p className="py-14 text-center text-[13px] text-dim">没有匹配的颜色</p>}
        {groups.map((g) => (
          <div key={g.name} className="mb-3 last:mb-0">
            {g.name && <div className="mb-1.5 text-xs text-faint">{g.name}</div>}
            <div className="flex flex-wrap gap-1.5">
              {g.items.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-spec={s.id}
                  aria-label={`${s.series} ${s.colorName}`}
                  aria-pressed={s.id === selectedId}
                  onClick={() => onSelect(s)}
                  className="relative catalog-chip"
                >
                  <Swatch
                    {...lookOf(s)}
                    className={`h-9 w-9 rounded-md ${s.id === selectedId ? 'outline-2 outline-offset-2 outline-fg' : ''}`}
                  />
                  {(owned?.get(s.id) ?? 0) > 0 && (
                    <span
                      className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-stage bg-accent"
                      title="有现货"
                    />
                  )}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2.5 flex min-h-5 flex-wrap items-center gap-2 break-all text-[13px]">
        {shown && (
          <>
            <span className="font-medium">{shown.colorName}</span>
            <span className="text-dim">
              {shown.brandId !== 'bambu-lab' && `${brandMap.get(shown.brandId)?.shortName ?? ''} `}
              {shown.series}
            </span>
            <span className="shrink-0 text-dim">{shown.diameterMm ?? 1.75} mm</span>
            {shown.colorCode && <span className="font-mono text-dim">{shown.colorCode}</span>}
            {similarTo && (
              <span className="num ml-auto text-dim" title={colorDistanceHint}>
                {colorDistanceLabel(colorDistanceLab(similarTo, shown.colorHex))}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
};
