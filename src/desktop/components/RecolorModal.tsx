import React, { useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { Brand, FilamentSpec, SpoolItem } from '@shared/types';
import { lookOf } from '../look';
import { SpecPicker } from './SpecPicker';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, Modal, Segmented, SeriesTag } from './ui';

interface RecolorModalProps {
  spool: SpoolItem;
  /** 同一颜色的全部卷，含当前这一卷 */
  siblingIds: string[];
  brands: Brand[];
  specs: FilamentSpec[];
  owned: Map<string, number>;
  onClose: () => void;
  onSave: (spoolIds: string[], spec: FilamentSpec) => void;
}

/** 颜色录错时换成别的颜色；余量、位置等都保留 */
export const RecolorModal: React.FC<RecolorModalProps> = ({
  spool,
  siblingIds,
  brands,
  specs,
  owned,
  onClose,
  onSave,
}) => {
  const specMap = useMemo(() => new Map(specs.map((s) => [s.id, s])), [specs]);
  const [specId, setSpecId] = useState(spool.specId);
  const [scope, setScope] = useState<'one' | 'all'>('one');
  const from = specMap.get(spool.specId);
  const to = specMap.get(specId);
  const changed = to !== undefined && specId !== spool.specId;
  const many = siblingIds.length > 1;
  const ids = many && scope === 'all' ? siblingIds : [spool.id];
  const fill = spool.remainingG / Math.max(1, spool.initialWeightG);

  const side = (spec: FilamentSpec | undefined, active: boolean) => (
    <div className={`flex min-w-0 flex-1 items-center gap-3 ${active ? '' : 'opacity-60'}`}>
      {spec && active ? (
        <SpoolGlyph {...lookOf(spec)} fill={fill} format={spool.format} size={56} />
      ) : spec ? (
        <SpoolGlyph {...lookOf(spec)} fill={fill} format={spool.format} size={44} />
      ) : (
        <span className="h-14 w-14 shrink-0 rounded-full border border-dashed border-line-2" />
      )}
      <div className="min-w-0">
        <div className="truncate text-sm font-medium">
          {spec ? spec.colorName : <span className="text-faint">选择新颜色</span>}
        </div>
        {spec && (
          <div className="mt-1 flex items-center gap-2 text-xs text-dim">
            <SeriesTag spec={spec} />
            <span className="font-mono">{spec.colorCode}</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      title="更换颜色"
      onClose={onClose}
      onSubmit={() => changed && onSave(ids, to)}
      width={620}
      footer={
        <>
          {many && (
            <Segmented
              label="修改范围"
              className="mr-auto w-56"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'one', label: '仅此卷' },
                { value: 'all', label: `全部 ${siblingIds.length} 卷` },
              ]}
            />
          )}
          <Button kind="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" kind="primary" disabled={!changed}>
            {ids.length > 1 ? `更换 ${ids.length} 卷` : '确认更换'}
          </Button>
        </>
      }
    >
      <div className="mb-4 flex h-[84px] items-center gap-4 rounded-xl bg-stage px-5">
        {side(from, false)}
        <ArrowRight className="h-4 w-4 shrink-0 text-dim" />
        {side(changed ? to : undefined, true)}
      </div>
      <SpecPicker
        specs={specs}
        brands={brands}
        selectedId={specId}
        onSelect={(s) => setSpecId(s.id)}
        initialMaterial={from?.material}
        initialBrand={from?.brandId}
        owned={owned}
        height={280}
      />
    </Modal>
  );
};
