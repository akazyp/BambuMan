import React, { useState } from 'react';
import type { DatabaseSchema, SpoolItem, SpoolMove } from '@shared/types';
import { amsWarning, externalPrinter, returnLocationFor, storageLocations } from '@shared/feeds';
import { formatWeight } from '../labels';
import { lookOf } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, Modal } from './ui';

export interface MoveRequest {
  spool: SpoolItem;
  location?: string;
  previous?: SpoolItem;
}

export const MoveDialog: React.FC<{
  request: MoveRequest;
  db: DatabaseSchema;
  onClose: () => void;
  onSave: (move: SpoolMove) => Promise<void>;
}> = ({ request, db, onClose, onSave }) => {
  const { spool, location, previous } = request;
  const shelves = storageLocations(db.settings.locations);
  const [chosenShelf, setChosenShelf] = useState<string>();
  const returnTo = chosenShelf ?? returnLocationFor(previous ?? spool, shelves);
  const [source, setSource] = useState(
    spool.location === location ? spool.externalFeed?.sourceLocation || '' : '',
  );
  const [saving, setSaving] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const warning =
    location && !externalPrinter(location) && amsWarning(db.specs.find((p) => p.id === spool.specId));
  const same = spool.location === location;
  const close = () => {
    if (!saving) onClose();
  };
  const save = async () => {
    if (saving || (warning && !confirmed)) return;
    setSaving(true);
    try {
      await onSave({
        spoolId: spool.id,
        updatedAt: spool.updatedAt,
        location: location ?? returnTo,
        confirmAmsRisk: !!warning && confirmed,
        replaceId: previous?.id,
        returnTo: previous ? chosenShelf : undefined,
        sourceLocation: source || undefined,
      });
    } finally {
      setSaving(false);
    }
  };
  const roll = (s: SpoolItem) => {
    const spec = db.specs.find((p) => p.id === s.specId);
    if (!spec) return null;
    const brand = db.brands.find((b) => b.id === spec.brandId);
    return (
      <div className="flex items-center gap-3 rounded-lg bg-stage p-3">
        <SpoolGlyph {...lookOf(spec)} size={44} format={s.format} fill={s.remainingG / s.initialWeightG} />
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium">
            {brand?.shortName || brand?.name} · {spec.series} · {spec.colorName}
          </p>
          <p className="mt-1 text-xs text-dim">
            {s.location} {formatWeight(s.remainingG)}
          </p>
        </div>
      </div>
    );
  };
  return (
    <Modal
      width={440}
      title={
        location
          ? (same ? '调整供料位置' : previous ? '更换耗材' : '关联耗材') + ' · ' + location
          : '取下耗材'
      }
      onClose={close}
      onSubmit={save}
      footer={
        <>
          <Button onClick={close} disabled={saving}>
            取消
          </Button>
          <Button kind="primary" type="submit" disabled={saving || (!!warning && !confirmed)}>
            {!location ? '确认取下' : same ? '保存' : previous ? '确认更换' : '确认关联'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        {roll(spool)}
        {warning && (
          <div className="space-y-2 rounded-lg bg-warn/10 p-3">
            <p className="leading-5 text-warn">{warning}</p>
            <label className="flex min-h-8 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              我已核对实物，仍要登记到此槽位
            </label>
          </div>
        )}
        {location && externalPrinter(location) && (
          <label className="flex items-center justify-between gap-4">
            料卷放在
            <select className="field max-w-64" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">打印机外挂料架</option>
              {shelves
                .filter((n) => n !== '未分配')
                .map((n) => (
                  <option key={n} value={n}>
                    {n}（直接供料）
                  </option>
                ))}
            </select>
          </label>
        )}
        {previous && (
          <>
            <p className="pt-2 text-dim">换下这卷耗材</p>
            {roll(previous)}
          </>
        )}
        {(previous || !location) && (
          <label className="flex items-center justify-between gap-4">
            取下后放到
            <select
              className="field max-w-64"
              value={returnTo}
              onChange={(e) => setChosenShelf(e.target.value)}
            >
              {shelves.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
        <p className="text-xs leading-5 text-dim">只更新库存记录，进退料请在打印机上操作。</p>
      </div>
    </Modal>
  );
};
