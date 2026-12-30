import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PackageX, Plus, Trash2 } from 'lucide-react';
import { fixedLocation, locationError } from '@shared/locationNames';
import type { AppSettings, Brand, FilamentSpec, SpoolFormat, SpoolItem, SpoolStatus } from '@shared/types';
import {
  FORMAT_LABEL,
  STATUS_META,
  STATUS_ORDER,
  formatWeight,
  hueRank,
  matchesQuery,
  specHaystack,
} from '../labels';
import { lookOf } from '../look';
import {
  groupStatus,
  externalPrinter,
  sourceOf,
  shortFeedName,
  storageLocations,
  type FeedGroup,
} from '@shared/feeds';
import { LocationName } from './InlineEdit';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, Chip, IconButton, Modal, SearchField, TopBar } from './ui';

interface SpoolListViewProps {
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  groups: FeedGroup[];
  locations: string[];
  defaultLocation: string;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<boolean | undefined>;
  onRenameLocation: (from: string, to: string) => Promise<void>;
  onSelectSpool: (specId: string, spoolId: string) => void;
  onMoveSpool: (spool: SpoolItem, location: string) => void;
  onMarkEmpty: (spool: SpoolItem) => void;
}

interface Roll {
  spool: SpoolItem;
  spec: FilamentSpec;
  brand?: Brand;
}

/** 收纳：每个位置是一层货架，拖动料卷即可换位置 */
export const SpoolListView: React.FC<SpoolListViewProps> = ({
  brands,
  specs,
  spools,
  locations,
  groups,
  defaultLocation,
  onUpdateSettings,
  onRenameLocation,
  onSelectSpool,
  onMoveSpool,
  onMarkEmpty,
}) => {
  const [feedType, setFeedType] = useState<'ams' | 'external'>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<SpoolStatus | 'all'>('all');
  const [format, setFormat] = useState<SpoolFormat | 'all'>('all');
  const dragSource = useRef<SpoolItem | null>(null);
  const [dragged, setDragged] = useState<SpoolItem | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const [dialog, setDialog] = useState<'add' | 'remove'>();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const occupied = useMemo(() => new Set(spools.flatMap((sp) => [sp.location, sourceOf(sp)])), [spools]);
  const addProblem = dialog === 'add' && name.trim() ? locationError(name, [...locations, ...occupied]) : '';
  const canRemove = (loc: string) =>
    locations.includes(loc) && !fixedLocation(loc) && !occupied.has(loc) && loc !== defaultLocation;
  const returning =
    dialog === 'remove' ? spools.filter((s) => s.status === 'in_ams' && s.returnLocation === name).length : 0;
  const shelvesRef = useRef<HTMLDivElement>(null);
  const [added, setAdded] = useState('');
  useEffect(() => {
    if (!added || dialog || !locations.includes(added)) return;
    const shelf = Array.from(shelvesRef.current?.querySelectorAll<HTMLElement>('[data-location]') ?? []).find(
      (el) => el.dataset.location === added,
    );
    shelf?.scrollIntoView({ block: 'nearest' });
    setAdded('');
  }, [added, dialog, locations]);

  const savePlace = async () => {
    if (!dialog || saving) return;
    const adding = dialog === 'add';
    const loc = adding ? name.trim() : name;
    if (adding ? !loc || addProblem : !canRemove(loc)) return;
    setSaving(true);
    try {
      const next = adding ? [...locations, loc] : locations.filter((n) => n !== loc);
      if (await onUpdateSettings({ locations: next })) {
        if (adding) setAdded(loc);
        setDialog(undefined);
      }
    } finally {
      setSaving(false);
    }
  };
  const closeDialog = () => {
    if (!saving) setDialog(undefined);
  };

  const all = useMemo<Roll[]>(() => {
    const specMap = new Map(specs.map((s) => [s.id, s]));
    const brandMap = new Map(brands.map((b) => [b.id, b]));
    return spools.flatMap((spool) => {
      const spec = specMap.get(spool.specId);
      return spec ? [{ spool, spec, brand: brandMap.get(spec.brandId) }] : [];
    });
  }, [spools, specs, brands]);

  const counts = useMemo(() => {
    const c: Record<SpoolStatus, number> = { unopened: 0, opened: 0, in_ams: 0, empty: 0 };
    for (const r of all) c[r.spool.status]++;
    return c;
  }, [all]);

  const byLocation = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, Roll[]>();
    for (const r of all) {
      if (status === 'in_ams' && feedType && !!r.spool.externalFeed !== (feedType === 'external')) continue;
      if (status !== 'all' && r.spool.status !== status) continue;
      if (format !== 'all' && r.spool.format !== format) continue;
      if (
        q &&
        !matchesQuery(
          `${specHaystack(r.spec, `${r.brand?.name} ${r.brand?.shortName}`)} ${r.spool.location} ${sourceOf(r.spool)} ${r.spool.notes ?? ''}`,
          q,
        )
      ) {
        continue;
      }
      const list = map.get(r.spool.location) ?? [];
      list.push(r);
      map.set(r.spool.location, list);
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) =>
          hueRank(a.spec.colorHex) - hueRank(b.spec.colorHex) ||
          a.spec.id.localeCompare(b.spec.id) ||
          b.spool.remainingG - a.spool.remainingG,
      );
    }
    return map;
  }, [all, query, status, format, feedType]);

  const places = useMemo(() => {
    const names = Array.from(new Set([...locations, ...all.map((r) => r.spool.location)]));
    const shelves = storageLocations(names).sort(
      (a, b) =>
        Number(a === '未分配') - Number(b === '未分配') ||
        (byLocation.get(b)?.length ?? 0) - (byLocation.get(a)?.length ?? 0),
    );
    return { shelves };
  }, [locations, all, byLocation]);

  const shownCount = Array.from(byLocation.values()).reduce((n, l) => n + l.length, 0);
  const finishDrag = () => {
    dragSource.current = null;
    setDragged(null);
    setOver(null);
  };

  const dropProps = (key: string, act: (spool: SpoolItem) => void) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragSource.current) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (over !== key) setOver(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === key ? null : o));
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const source = dragSource.current;
      finishDrag();
      if (source && e.dataTransfer.getData('text/plain') === source.id) act(source);
    },
  });
  const moveTo = (location: string) => (spool: SpoolItem) => {
    if (spool.location !== location) onMoveSpool(spool, location);
  };

  const renderRoll = ({ spool, spec }: Roll, size: number, tucked = false) => (
    <button
      key={spool.id}
      type="button"
      draggable
      title={`${spec.series} ${spec.colorName}，${formatWeight(spool.remainingG)}，${STATUS_META[spool.status].label}${spool.notes ? `，${spool.notes}` : ''}`}
      aria-label={`${spec.series} ${spec.colorName}，${formatWeight(spool.remainingG)}，${STATUS_META[spool.status].label}，${spool.location}`}
      onClick={() => onSelectSpool(spec.id, spool.id)}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', spool.id);
        const glyph = e.currentTarget.querySelector('.spool');
        if (glyph) e.dataTransfer.setDragImage(glyph, size / 2, size / 2);
        // 松手可能早于下一帧。立即记录拖动对象，只推迟图标变淡的时机。
        dragSource.current = spool;
        requestAnimationFrame(() => {
          if (dragSource.current === spool) setDragged(spool);
        });
      }}
      onDragEnd={finishDrag}
      className={`relative shrink-0 cursor-grab rounded-full transition duration-200 ease-out-soft hover:z-10 hover:-translate-y-0.5 focus-visible:z-10 active:cursor-grabbing ${
        dragged?.id === spool.id ? 'opacity-25' : spool.status === 'empty' ? 'opacity-50' : ''
      }`}
      style={{ marginLeft: tucked ? -size * 0.7 : undefined }}
    >
      <SpoolGlyph
        {...lookOf(spec)}
        fill={spool.remainingG / Math.max(1, spool.initialWeightG)}
        format={spool.format}
        size={size}
      />
      <span
        className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{ backgroundColor: STATUS_META[spool.status].color }}
      />
    </button>
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <TopBar title="收纳" meta={`${shownCount} 卷`}>
        <label className="mr-2 flex items-center gap-2 whitespace-nowrap text-[13px] text-dim">
          默认入库
          <select
            aria-label="默认入库位置"
            className="field w-40! truncate text-fg"
            value={defaultLocation}
            onChange={(e) => void onUpdateSettings({ defaultScanLocation: e.target.value })}
          >
            {storageLocations(locations).map((loc) => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>
        </label>
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="搜颜色或位置"
          className="w-48 max-[1120px]:w-40"
        />
        <Button
          kind="primary"
          onClick={() => {
            setName('');
            setDialog('add');
          }}
        >
          <Plus className="size-4" />
          添加位置
        </Button>
      </TopBar>
      <div className="flex flex-wrap items-center gap-2 px-6 pb-4">
        <Chip
          active={status === 'all'}
          onClick={() => {
            setFeedType(undefined);
            setStatus('all');
          }}
        >
          全部
        </Chip>
        {STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => (
          <Chip
            key={s}
            active={status === s}
            onClick={() => {
              setFeedType(undefined);
              setStatus(status === s ? 'all' : s);
            }}
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: STATUS_META[s].color }} />
            {STATUS_META[s].label}
            <span className="num opacity-70">{counts[s]}</span>
          </Chip>
        ))}
        {status === 'in_ams' &&
          (['ams', 'external'] as const).map((kind) => (
            <Chip
              key={kind}
              active={feedType === kind}
              onClick={() => setFeedType(feedType === kind ? undefined : kind)}
            >
              {kind === 'ams' ? 'AMS' : '外挂'}
            </Chip>
          ))}
        <span className="mx-1 h-4 w-px bg-line-2" />
        {(['spool', 'refill'] as const).map((f) => (
          <Chip key={f} active={format === f} onClick={() => setFormat(format === f ? 'all' : f)}>
            {FORMAT_LABEL[f]}
          </Chip>
        ))}
      </div>

      <div ref={shelvesRef} className="min-h-0 flex-1 overflow-y-auto px-6 pb-28 pt-1">
        {groups.map((group) => (
          <section key={group.printerNo} aria-label={group.name + ' 供料位置'} className="a-rise mb-6">
            <div className="mb-2.5 flex items-center gap-2 text-sm font-medium">
              {group.name}
              <span className="text-xs font-normal text-dim">{groupStatus(group)}</span>
            </div>
            <div className={`grid gap-3 ${group.slots.length === 5 ? 'grid-cols-5' : 'grid-cols-4'}`}>
              {group.slots.map((loc) => {
                const list = byLocation.get(loc) ?? [];
                const hint = group.hints?.[loc];
                const filtered =
                  !list.length && all.some((r) => r.spool.location === loc && r.spool.status === 'in_ams');
                return (
                  <div
                    key={loc}
                    data-feed={loc}
                    {...(group.locked ? {} : dropProps(loc, moveTo(loc)))}
                    className={`flex min-h-[144px] flex-col items-center justify-between gap-2 rounded-lg py-3 transition ${
                      over === loc
                        ? 'bg-accent/15 shadow-[inset_0_0_0_1.5px_var(--color-accent)]'
                        : 'bg-panel'
                    }`}
                  >
                    <div className="flex h-[92px] items-center justify-center">
                      {list.length > 0 ? (
                        list.map((r, i) => renderRoll(r, 88, i > 0))
                      ) : (
                        <span className="h-[84px] w-[84px] rounded-full border border-dashed border-line-2" />
                      )}
                    </div>
                    <div className="flex flex-wrap items-baseline justify-center gap-x-2 px-2 text-[13px]">
                      <span className={externalPrinter(loc) ? 'text-accent' : 'text-dim'}>
                        {shortFeedName(loc)}
                      </span>
                      {list[0] && (
                        <span className="max-w-24 truncate font-medium">{list[0].spec.colorName}</span>
                      )}
                      {list[0] && <span className="num">{formatWeight(list[0].spool.remainingG)}</span>}
                      {list[0]?.spool.externalFeed?.sourceLocation && (
                        <span className="max-w-32 truncate text-xs text-dim">
                          {sourceOf(list[0].spool)}供料
                        </span>
                      )}
                      {filtered ? (
                        <span className="text-xs text-faint">已筛选隐藏</span>
                      ) : (
                        !list.length && hint && <span className="text-xs text-dim">未关联</span>
                      )}
                      {!filtered && (hint || group.active === loc) && (
                        <span className="w-full truncate text-center text-xs text-dim">
                          {group.active === loc && <span className="text-accent">进料中{hint && ' · '}</span>}
                          {hint}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        <h2 className="mb-3 text-sm font-medium">收纳位置</h2>

        {shownCount === 0 && all.length > 0 && (
          <div className="flex items-center gap-3 pb-5 text-sm text-dim">
            没有符合条件的料卷
            <button
              type="button"
              className="text-accent"
              onClick={() => {
                setQuery('');
                setStatus('all');
                setFormat('all');
              }}
            >
              清除筛选
            </button>
          </div>
        )}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(400px,1fr))] items-start gap-x-6 gap-y-5">
          {places.shelves.map((loc, k) => {
            const list = byLocation.get(loc) ?? [];
            const wide = list.length > 9;
            // 同规格同形式的卷叠放成一摞
            const piles: Roll[][] = [];
            for (const r of list) {
              const prev = piles[piles.length - 1];
              if (prev && prev[0].spec.id === r.spec.id && prev[0].spool.format === r.spool.format)
                prev.push(r);
              else piles.push([r]);
            }
            return (
              <section
                key={loc}
                data-location={loc}
                {...dropProps(loc, moveTo(loc))}
                className={`a-rise flex min-w-0 flex-col border-t transition ${wide ? 'col-span-full' : ''} ${
                  over === loc ? 'border-accent bg-accent/10' : 'border-line-2'
                }`}
                style={{ animationDelay: `${Math.min(k, 5) * 25}ms` }}
              >
                <div className="flex min-h-11 items-center justify-between gap-4 py-1 text-sm">
                  <h2 className="min-w-0 flex-1 font-medium">
                    {locations.includes(loc) ? (
                      <LocationName
                        name={loc}
                        names={[...places.shelves, ...groups.flatMap((g) => g.slots)]}
                        onRename={async (from, to) => {
                          await onRenameLocation(from, to);
                          if (query.trim() && from.toLowerCase().includes(query.trim().toLowerCase()))
                            setQuery(to);
                        }}
                      />
                    ) : (
                      <span className="block truncate" title={loc}>
                        {loc}
                      </span>
                    )}
                  </h2>
                  <span className="num shrink-0 text-[13px] text-dim">
                    {list.length > 0 &&
                      `${list.length} 卷 · ${formatWeight(list.reduce((n, r) => n + r.spool.remainingG, 0))}`}
                  </span>
                  {canRemove(loc) && (
                    <IconButton
                      label={`删除位置 ${loc}`}
                      className="hover:text-danger!"
                      onClick={() => {
                        setName(loc);
                        setDialog('remove');
                      }}
                    >
                      <Trash2 className="size-4" />
                    </IconButton>
                  )}
                </div>
                <div className="flex flex-wrap items-start gap-x-5 gap-y-4 py-2">
                  {piles.map((pile) => (
                    <div key={pile[0].spool.id} className="flex min-w-0 max-w-full flex-col items-center">
                      <div className="flex max-w-full overflow-x-auto p-1">
                        {pile.map((r, i) => renderRoll(r, 68, i > 0))}
                      </div>
                      <div className="mt-1.5 text-center">
                        <div className="max-w-24 truncate text-[13px]" title={pile[0].spec.series}>
                          {pile[0].spec.colorName}
                        </div>
                        <div className="num text-xs text-dim">
                          {pile[0].spec.material === 'Support' ? '支撑' : pile[0].spec.material}
                          {pile.length > 1
                            ? ` × ${pile.length}`
                            : ` · ${formatWeight(pile[0].spool.remainingG)}`}
                        </div>
                      </div>
                    </div>
                  ))}
                  {list.length === 0 && (
                    <span className="w-full rounded-lg border border-dashed border-line-2 py-4 text-center text-[13px] text-faint">
                      {dragged ? '放到这里' : query || status !== 'all' || format !== 'all' ? '无匹配' : '空'}
                    </span>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {dialog === 'add' && (
        <Modal
          title="添加位置"
          width={400}
          onClose={closeDialog}
          onSubmit={() => void savePlace()}
          footer={
            <>
              <Button disabled={saving} onClick={closeDialog}>
                取消
              </Button>
              <Button type="submit" kind="primary" disabled={saving || !name.trim() || !!addProblem}>
                添加
              </Button>
            </>
          }
        >
          <input
            autoFocus
            aria-label="新位置"
            placeholder="位置名称"
            value={name}
            disabled={saving}
            onChange={(e) => setName(e.target.value)}
            className="field w-full"
          />
          {addProblem && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {addProblem}
            </p>
          )}
        </Modal>
      )}
      {dialog === 'remove' && (
        <Modal
          title="移除存放位置"
          width={400}
          onClose={closeDialog}
          footer={
            <>
              <Button autoFocus disabled={saving} onClick={closeDialog}>
                取消
              </Button>
              <Button kind="danger" disabled={saving || !canRemove(name)} onClick={() => void savePlace()}>
                确认移除
              </Button>
            </>
          }
        >
          <p className="break-words text-sm text-dim">
            {canRemove(name) ? `移除空置的「${name}」？` : '位置已变更，请重新选择。'}
          </p>
          {canRemove(name) && returning > 0 && (
            <p className="mt-2 text-sm text-warn">
              有 {returning} 卷在机耗材计划放回这里。移除后，它们下机时将放到「未分配」。
            </p>
          )}
        </Modal>
      )}

      {/* 拖动时出现的“用完了”投放区 */}
      {dragged && dragged.status !== 'empty' && (
        <div className="a-rise pointer-events-none absolute inset-x-0 bottom-6 flex justify-center">
          <div
            {...dropProps('__empty', onMarkEmpty)}
            className={`pointer-events-auto flex h-16 w-72 items-center justify-center gap-2.5 rounded-2xl border border-dashed text-sm transition ${
              over === '__empty'
                ? 'scale-105 border-warn bg-warn/25 text-warn'
                : 'border-line-2 bg-raised text-dim'
            }`}
          >
            <PackageX className="h-5 w-5" />
            用完了，拖到这里
          </div>
        </div>
      )}
    </div>
  );
};
