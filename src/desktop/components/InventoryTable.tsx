import React, { useDeferredValue, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  FolderInput,
  GalleryHorizontal,
  LayoutGrid,
  List,
  Plus,
} from 'lucide-react';
import { inventoryRows } from '@shared/inventoryList';
import { diameterOf } from '@shared/diameter';
import { storageLocations } from '@shared/feeds';
import { userGuide } from '@shared/guidance';
import type { DatabaseSchema, SpoolRef } from '@shared/types';
import { FORMAT_LABEL, STATUS_META, STATUS_ORDER, formatWeight, matchesQuery, specHaystack } from '../labels';
import { Button, Modal, SearchField, Segmented, TopBar } from './ui';

interface Props {
  db: DatabaseSchema;
  onGoToCatalog: () => void;
  onVisual: (mode: 'wall' | 'flow') => void;
  onOpen: (specId: string, id: string) => void;
  onMove: (refs: SpoolRef[], location: string) => Promise<void>;
  onToast: (text: string, kind?: 'success' | 'warning') => void;
}
const ORDER = ['color', 'brand', 'weight', 'place', 'status', 'date'] as const;
type Sort = (typeof ORDER)[number];
const columns: Record<Sort, string> = {
  color: '颜色 / 色号',
  brand: '品牌 / 系列',
  weight: '剩余克数',
  place: '位置',
  status: '状态',
  date: '入库日期',
};
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const pageSize = 100;
const field = 'field max-w-40 truncate';

export function InventoryTable({ db, onGoToCatalog, onVisual, onOpen, onMove, onToast }: Props) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('active');
  const [place, setPlace] = useState('');
  const [material, setMaterial] = useState('');
  const [sort, setSort] = useState<Sort>('date');
  const [desc, setDesc] = useState(true);
  const [selected, setSelected] = useState(new Map<string, string>());
  const [moving, setMoving] = useState(false);
  const [shelf, setShelf] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const q = useDeferredValue(query.trim().toLowerCase());
  const shelves = storageLocations(db.settings.locations);
  const all = useMemo(() => inventoryRows(db), [db]);
  const materials = Array.from(new Set(all.map((r) => r.spec?.material).filter(Boolean))).sort();
  const places = Array.from(new Set(all.map((r) => r.location))).sort(collator.compare);
  const rows = useMemo(
    () =>
      all
        .filter(({ roll, spec, brand, location, source }) => {
          if (material && material !== spec?.material) return false;
          if (place && location !== place) return false;
          if (
            status === 'low'
              ? roll.status === 'empty' || roll.remainingG > db.settings.lowStockThresholdG
              : status === 'active'
                ? roll.status === 'empty'
                : status !== 'all' && status !== roll.status
          )
            return false;
          return (
            !q ||
            matchesQuery(
              [
                spec && specHaystack(spec, brand?.name),
                brand?.shortName,
                location,
                source,
                roll.id,
                roll.id.slice(-5),
                FORMAT_LABEL[roll.format],
                roll.notes,
              ].join(' '),
              q,
            )
          );
        })
        .sort((a, b) => {
          let result: number;
          switch (sort) {
            case 'brand':
              result = collator.compare(
                [a.brand?.name, a.spec?.series].join(' '),
                [b.brand?.name, b.spec?.series].join(' '),
              );
              break;
            case 'color':
              result = collator.compare(a.spec?.colorName ?? '', b.spec?.colorName ?? '');
              break;
            case 'place':
              result = collator.compare(a.location, b.location);
              break;
            case 'weight':
              result = a.roll.remainingG - b.roll.remainingG;
              break;
            case 'status':
              result = STATUS_ORDER.indexOf(a.roll.status) - STATUS_ORDER.indexOf(b.roll.status);
              break;
            case 'date':
              result = Date.parse(a.roll.createdAt) - Date.parse(b.roll.createdAt);
              break;
          }
          return (desc ? -result : result) || collator.compare(a.roll.id, b.roll.id);
        }),
    [q, all, material, place, status, sort, desc, db.settings.lowStockThresholdG],
  );
  const total = rows.reduce((n, r) => n + (r.roll.status === 'empty' ? 0 : r.roll.remainingG), 0);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = rows.slice(current * pageSize, (current + 1) * pageSize);
  const selectable = visible.filter((r) => r.roll.status !== 'in_ams');
  const picked = selectable.filter((r) => selected.has(r.roll.id));
  const pickedAll = picked.length === selectable.length && picked.length > 0;
  const stale =
    selected.size !== picked.length || picked.some((r) => selected.get(r.roll.id) !== r.roll.updatedAt);
  const clear = () => setSelected(new Map());
  const reset = () => {
    clear();
    setPage(0);
  };
  const choosePage = () => {
    if (pickedAll) clear();
    else setSelected(new Map(selectable.map((r) => [r.roll.id, r.roll.updatedAt])));
  };
  const refs = () => Array.from(selected, ([id, updatedAt]) => ({ id, updatedAt }));
  const save = async () => {
    if (!shelf || stale || !selected.size || busy) return;
    setBusy(true);
    try {
      await onMove(refs(), shelf);
      setMoving(false);
      clear();
    } catch (e) {
      onToast(userGuide(e, 'database'), 'warning');
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    if (stale || busy || !window.bambuApi) return;
    setBusy(true);
    try {
      const input = selected.size ? refs() : rows.map(({ roll: { id, updatedAt } }) => ({ id, updatedAt }));
      const res = await window.bambuApi.exportInventoryCsv(input);
      if (res.ok) onToast('已导出 ' + input.length + ' 卷的盘点清单');
      else if (!res.cancelled) onToast(userGuide(res.error, 'export'), 'warning');
    } catch (e) {
      onToast(userGuide(e, 'export'), 'warning');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full flex-col">
      <TopBar title="库存" meta={rows.length + ' 卷 · ' + formatWeight(total)}>
        <Button onClick={download} disabled={!rows.length || busy || stale}>
          <Download size={15} />
          {selected.size ? '导出所选 ' + selected.size + ' 卷' : '导出筛选结果'}
        </Button>
        <Segmented<'flow' | 'wall' | 'list'>
          label="浏览方式"
          value="list"
          options={[
            {
              value: 'flow',
              label: (
                <>
                  <GalleryHorizontal size={15} />
                  流转
                </>
              ),
            },
            {
              value: 'wall',
              label: (
                <>
                  <LayoutGrid size={15} />
                  色墙
                </>
              ),
            },
            {
              value: 'list',
              label: (
                <>
                  <List size={15} />
                  列表
                </>
              ),
            },
          ]}
          onChange={(value) => {
            if (value !== 'list') onVisual(value);
          }}
        />
        <Button kind="primary" onClick={onGoToCatalog}>
          <Plus size={15} />
          选款入库
        </Button>
      </TopBar>
      <div className="flex items-center gap-2 px-6 pb-4">
        <SearchField
          className="min-w-48 flex-1"
          value={query}
          onChange={(v) => {
            reset();
            setQuery(v);
          }}
          placeholder="颜色、色号、卷号、位置或备注"
        />
        <select
          aria-label="筛选材质"
          className={field}
          value={material}
          onChange={(e) => {
            reset();
            setMaterial(e.target.value);
          }}
        >
          <option value="">全部材质</option>
          {materials.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          aria-label="筛选位置"
          className={field}
          value={place}
          onChange={(e) => {
            reset();
            setPlace(e.target.value);
          }}
        >
          <option value="">全部位置</option>
          {places.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          aria-label="筛选状态"
          className={field}
          value={status}
          onChange={(e) => {
            reset();
            setStatus(e.target.value);
          }}
        >
          <option value="active">在库</option>
          <option value="low">单卷 ≤ {db.settings.lowStockThresholdG} g</option>
          {STATUS_ORDER.map((v) => (
            <option key={v} value={v}>
              {STATUS_META[v].label}
            </option>
          ))}
          <option value="all">全部状态</option>
        </select>
        <Button
          kind="ghost"
          onClick={() => {
            reset();
            setMaterial('');
            setPlace('');
            setStatus('active');
            setQuery('');
          }}
        >
          重置
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-6 pb-24" key={current}>
        <table className="w-full table-fixed text-left text-[13px]" aria-label="逐卷盘点">
          <colgroup>
            <col className="w-9" />
            <col />
            <col />
            <col className="w-[14%]" />
            <col className="w-[17%]" />
            <col className="w-[11%]" />
            <col className="w-[13%]" />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-panel text-xs text-dim">
            <tr>
              <th className="rounded-l-lg px-3 py-2">
                <input
                  type="checkbox"
                  className="size-4 accent-accent"
                  aria-label="选择本页可移动料卷"
                  checked={pickedAll}
                  ref={(el) => {
                    if (el) el.indeterminate = !!picked.length && !pickedAll;
                  }}
                  disabled={!selectable.length}
                  onChange={choosePage}
                />
              </th>
              {ORDER.map((key) => (
                <th
                  key={key}
                  aria-sort={key !== sort ? 'none' : desc ? 'descending' : 'ascending'}
                  className="last:rounded-r-lg"
                >
                  <button
                    type="button"
                    className="flex h-10 w-full items-center gap-1 whitespace-nowrap px-2 font-medium hover:text-fg"
                    onClick={() => {
                      reset();
                      setSort(key);
                      setDesc(key === sort ? !desc : key === 'date');
                    }}
                  >
                    {columns[key]}
                    {key === sort && (desc ? <ArrowDown size={14} /> : <ArrowUp size={14} />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map(({ roll: r, spec: p, brand, location }) => (
              <tr key={r.id} className={selected.has(r.id) ? 'bg-accent/8' : 'hover:bg-white/4'}>
                <td className="px-3">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent disabled:opacity-35"
                    title={r.status === 'in_ams' ? '在机料卷请先取下' : undefined}
                    aria-label={'选择 ' + p?.colorName + ' ' + r.id.slice(-5)}
                    disabled={r.status === 'in_ams'}
                    checked={selected.has(r.id)}
                    onChange={(e) => {
                      const next = new Map(selected);
                      if (e.target.checked) next.set(r.id, r.updatedAt);
                      else next.delete(r.id);
                      setSelected(next);
                    }}
                  />
                </td>
                <td className="p-2">
                  <button
                    type="button"
                    onClick={() => onOpen(r.specId, r.id)}
                    className="flex min-h-11 w-full items-center gap-2 text-left hover:text-accent"
                  >
                    <span
                      className="size-6 shrink-0 rounded-full border border-line"
                      style={{ backgroundColor: p?.colorHex }}
                    />
                    <span className="min-w-0">
                      <span className="block truncate font-medium" title={p?.colorName}>
                        {p?.colorName || '未知色卡'}
                      </span>
                      <span className="num mt-1 block truncate text-xs text-dim">
                        {p?.colorCode || p?.colorHex} · …{r.id.slice(-5)}
                      </span>
                    </span>
                  </button>
                </td>
                <td className="px-2">
                  <p className="truncate" title={[brand?.name, p?.series].join(' · ')}>
                    {brand?.shortName || brand?.name} · {p?.series}
                  </p>
                  <p className="mt-1 truncate text-xs text-dim">
                    {diameterOf(p)} mm · {FORMAT_LABEL[r.format]}
                  </p>
                </td>
                <td className="num px-2">
                  <span
                    className={
                      r.status !== 'empty' && r.remainingG <= db.settings.lowStockThresholdG
                        ? 'text-warn'
                        : ''
                    }
                  >
                    {r.remainingG} g
                  </span>
                  <div className="mt-2 h-1 max-w-20 rounded bg-white/10">
                    <div
                      className="h-1 rounded bg-accent"
                      style={{
                        width: Math.min(100, (100 * r.remainingG) / Math.max(1, r.initialWeightG)) + '%',
                      }}
                    />
                  </div>
                </td>
                <td className="px-2">
                  <p className="truncate" title={location}>
                    {location}
                  </p>
                  {r.externalFeed?.sourceLocation && (
                    <p className="mt-1 truncate text-xs text-dim">{r.externalFeed.sourceLocation}</p>
                  )}
                </td>
                <td className="px-2">
                  {STATUS_META[r.status].label}
                  {r.sample && <div className="mt-1 text-xs text-dim">示例</div>}
                </td>
                <td className="num px-2 text-xs text-dim">
                  {new Date(r.createdAt).toLocaleDateString('zh-CN')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="py-16 text-center text-sm text-dim">没有符合筛选条件的料卷</p>}
      </div>
      <footer className="flex min-h-16 items-center gap-3 border-t border-line px-6 text-[13px]">
        <span className="mr-auto text-dim" role="status">
          {stale
            ? '记录已变化，请重新选择'
            : selected.size
              ? '已选 ' + selected.size + ' 卷'
              : '在机料卷请先取下，再批量移动。'}
        </span>
        {!!selected.size && (
          <>
            <Button kind="ghost" onClick={clear}>
              取消选择
            </Button>
            <Button
              kind="primary"
              disabled={busy || stale}
              onClick={() => {
                setShelf('');
                setMoving(true);
              }}
            >
              <FolderInput size={15} />
              批量移动
            </Button>
          </>
        )}
        {pages > 1 && (
          <>
            <Button
              disabled={!current}
              onClick={() => {
                clear();
                setPage(current - 1);
              }}
            >
              上一页
            </Button>
            <span className="num">
              {current + 1} / {pages}
            </span>
            <Button
              disabled={current === pages - 1}
              onClick={() => {
                clear();
                setPage(current + 1);
              }}
            >
              下一页
            </Button>
          </>
        )}
      </footer>
      {moving && (
        <Modal
          width={440}
          title={'移动 ' + selected.size + ' 卷耗材'}
          onClose={() => {
            if (!busy) setMoving(false);
          }}
          onSubmit={save}
          footer={
            <>
              <Button disabled={busy} onClick={() => setMoving(false)}>
                取消
              </Button>
              <Button kind="primary" type="submit" disabled={!shelf || busy || stale}>
                确认移动
              </Button>
            </>
          }
        >
          <label className="text-[13px] text-dim">
            新收纳位置
            <select className="field mt-2" value={shelf} onChange={(e) => setShelf(e.target.value)}>
              <option value="">请选择位置</option>
              {shelves.map((loc) => (
                <option key={loc}>{loc}</option>
              ))}
            </select>
          </label>
          {stale && (
            <p role="alert" className="mt-3 text-sm text-warn">
              有料卷刚刚被修改，请重新选择后再移动。
            </p>
          )}
          <div className="mt-4 max-h-52 divide-y divide-line overflow-auto text-[13px]">
            {picked.map(({ roll, spec, location }) => (
              <p key={roll.id} className="flex justify-between gap-3 py-2">
                <span className="truncate">
                  {spec?.series} · {spec?.colorName} {roll.remainingG} g
                </span>
                <span className="truncate text-dim">{location}</span>
              </p>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
