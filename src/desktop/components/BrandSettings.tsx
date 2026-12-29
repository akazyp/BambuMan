import React, { useEffect, useMemo, useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { Brand, FilamentSpec, SpoolItem } from '@shared/types';
import { codeKey } from '@shared/colorCodes';
import { brandDeleteProblem } from '@shared/brandUsage';
import { userGuide } from '@shared/guidance';
import { InlineEdit } from './InlineEdit';
import { Button, IconButton, Modal, SearchField, Segmented } from './ui';

type View = 'active' | 'empty' | 'removed';

export interface BrandSettingsProps {
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  removedBuiltinBrands?: Brand[];
  onRestoreBrand: (id: string) => Promise<void>;
  onDeleteBrand: (id: string) => Promise<void>;
  onUpdateTare: (brand: Brand, grams: number) => Promise<void>;
  onManageBrand: (brand?: Brand) => void;
  onViewColors: (brandId: string) => void;
  onAddColor: (brandId: string) => void;
}

export const BrandSettings: React.FC<BrandSettingsProps> = ({
  brands,
  specs,
  spools,
  removedBuiltinBrands: removed = [],
  onManageBrand,
  onViewColors,
  onAddColor,
  onDeleteBrand,
  onRestoreBrand,
  onUpdateTare,
}) => {
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>('active');
  const [target, setTarget] = useState<Brand>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 名称调整后可能不再匹配原搜索。
  const signature = JSON.stringify(brands.map((b) => [b.id, b.name, b.shortName]));
  useEffect(() => setSearch(''), [signature]);
  const rows = useMemo(() => {
    const bySpec = new Map(specs.map((s) => [s.id, s.brandId]));
    const colors = new Map<string, number>();
    const rolls = new Map<string, number>();
    for (const { brandId } of specs) colors.set(brandId, (colors.get(brandId) ?? 0) + 1);
    for (const sp of spools) {
      const brandId = bySpec.get(sp.specId);
      if (brandId && sp.status !== 'empty') rolls.set(brandId, (rolls.get(brandId) ?? 0) + 1);
    }
    const ordered = [...brands.filter((b) => !b.isBuiltin).reverse(), ...brands.filter((b) => b.isBuiltin)];
    return ordered.map((b) => ({ brand: b, colors: colors.get(b.id) ?? 0, rolls: rolls.get(b.id) ?? 0 }));
  }, [brands, specs, spools]);
  const empty = rows.filter((r) => r.colors === 0);
  const query = codeKey(search);
  const matches = (b: Brand) => !query || [b.name, b.shortName, b.id].some((v) => codeKey(v).includes(query));
  const visible = (view === 'empty' ? empty : rows).filter((r) => matches(r.brand));
  const deleted = removed.filter(matches);
  const linked = target ? specs.filter((s) => s.brandId === target.id) : [];
  const problem = target ? brandDeleteProblem(linked, spools) : '';
  const changeView = (next: View) => {
    setView(next);
    setSearch('');
    setError('');
  };
  useEffect(() => {
    if ((view === 'removed' && !removed.length) || (view === 'empty' && !empty.length)) changeView('active');
  }, [view, removed.length, empty.length]);
  const apply = async (brand: Brand, restore = false) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (restore) await onRestoreBrand(brand.id);
      else await onDeleteBrand(brand.id);
      setTarget(undefined);
    } catch (err) {
      setError(userGuide(err, 'database'));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) {
      setError('');
      setTarget(undefined);
    }
  };

  const brandRow = ({ brand: b, colors, rolls }: (typeof rows)[number]) => (
    <tr key={b.id} className="h-[54px] border-b border-line hover:bg-white/[.025]">
      <th scope="row" className="pr-4 text-left font-medium">
        {b.isBuiltin ? (
          <span className="block truncate" title={b.name}>
            {b.name}
          </span>
        ) : (
          <button
            type="button"
            className="editable-value min-h-8 truncate"
            title={`编辑${b.name}的品牌资料`}
            aria-label={`编辑品牌 ${b.shortName}`}
            onClick={() => onManageBrand(b)}
          >
            {b.name}
            {!b.name.includes(b.shortName) && (
              <span className="ml-2 font-normal text-dim">{b.shortName}</span>
            )}
          </button>
        )}
      </th>
      <td>
        <div className="flex items-center justify-end gap-2">
          {colors ? (
            <button
              type="button"
              className="editable-value min-h-8 text-dim"
              aria-label={`查看${b.shortName}色卡`}
              onClick={() => onViewColors(b.id)}
            >
              {colors}
            </button>
          ) : (
            <span className="text-faint">暂无</span>
          )}
          <IconButton
            label={`为${b.shortName}添加颜色`}
            className="hover:text-accent!"
            onClick={() => onAddColor(b.id)}
          >
            <Plus className="size-4" />
          </IconButton>
        </div>
      </td>
      <td className={rolls ? 'font-medium' : 'text-faint'}>{rolls}</td>
      <td className="pr-12">
        <InlineEdit
          grams
          value={String(b.defaultSpoolTareG)}
          label={`编辑${b.shortName}空盘重`}
          inputLabel="默认空盘重（克）"
          reset={b.catalogTareG}
          title="点按修改，单独设置了空盘重的色卡不受影响"
          validate={(v) => (/^\d+$/.test(v) && Number(v) <= 5000 ? '' : '请输入 0 至 5000 的整数')}
          onSave={(v) => onUpdateTare(b, Number(v))}
        />
      </td>
      <td>
        <div className="flex justify-end">
          <IconButton
            label={`删除品牌 ${b.shortName}`}
            className="hover:text-danger!"
            onClick={() => {
              setError('');
              setTarget(b);
            }}
          >
            <Trash2 className="size-4" />
          </IconButton>
        </div>
      </td>
    </tr>
  );

  return (
    <section aria-label="品牌目录">
      <div className="mb-5 flex items-center gap-3">
        <div className="flex-1">
          <Segmented<View>
            label="筛选品牌"
            value={view}
            onChange={changeView}
            className="w-fit"
            options={[
              { value: 'active', label: `全部 ${rows.length}` },
              ...(empty.length ? [{ value: 'empty' as const, label: `暂无色卡 ${empty.length}` }] : []),
              ...(removed.length ? [{ value: 'removed' as const, label: `已删除 ${removed.length}` }] : []),
            ]}
          />
        </div>
        <SearchField value={search} onChange={setSearch} placeholder="搜索品牌或简称" className="w-48" />
        {view !== 'removed' && (
          <Button
            kind="primary"
            onClick={() => {
              changeView('active');
              onManageBrand();
            }}
          >
            <Plus className="size-4" />
            添加品牌
          </Button>
        )}
      </div>
      {view === 'removed' ? (
        <div className="divide-y divide-line">
          {error && (
            <p role="alert" className="py-2 text-sm text-danger">
              {error}
            </p>
          )}
          {deleted.map((b) => (
            <div key={b.id} className="flex min-h-14 items-center justify-between gap-3">
              <span className="truncate text-sm font-medium">{b.name}</span>
              <Button
                aria-label={`恢复品牌 ${b.shortName}`}
                disabled={busy}
                onClick={() => void apply(b, true)}
              >
                <RotateCcw className="size-4" />
                恢复
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <table className="num w-full table-fixed text-right text-sm" aria-label="品牌与现有库存">
          <thead className="text-[13px] text-dim">
            <tr className="border-b border-line-2 [&>th]:pb-3 [&>th]:font-normal">
              <th className="text-left">品牌</th>
              <th className="w-[21%] pr-[42px]">色卡款数</th>
              <th className="w-[17%]">在库卷数</th>
              <th className="w-[26%] pr-12">默认空盘重</th>
              <th className="w-9">
                <span className="sr-only">删除</span>
              </th>
            </tr>
          </thead>
          <tbody>{visible.map(brandRow)}</tbody>
        </table>
      )}
      {!(view === 'removed' ? deleted.length : visible.length) && (
        <div className="py-12 text-center text-sm text-dim">{query ? '没有匹配的品牌' : '暂无品牌'}</div>
      )}
      {target && (
        <Modal
          title={problem ? '暂不能删除品牌' : '删除品牌'}
          width={420}
          onClose={close}
          footer={
            <>
              <Button autoFocus disabled={busy} onClick={close}>
                {problem ? '关闭' : '取消'}
              </Button>
              {!problem && (
                <Button kind="danger" disabled={busy} onClick={() => void apply(target)}>
                  确认删除
                </Button>
              )}
            </>
          }
        >
          <p className="break-words text-sm leading-relaxed">
            {problem
              ? `「${target.shortName}」${problem}`
              : target.isBuiltin
                ? `删除「${target.name}」${linked.length ? `及随附的 ${linked.length} 款色卡` : ''}？可在“已删除”中恢复。`
                : `删除自建品牌「${target.name}」？删除后无法撤销。`}
          </p>
          {error && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {error}
            </p>
          )}
        </Modal>
      )}
    </section>
  );
};
