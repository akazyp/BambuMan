import React, { useState } from 'react';
import type { Brand, FilamentSpec, QuickAddOptions, SpoolFormat } from '@shared/types';
import { FORMAT_LABEL } from '../labels';
import { SpecPicker } from './SpecPicker';
import { Button, Modal, Segmented, Toggle } from './ui';

interface BindBarcodeModalProps {
  barcode: string;
  brands: Brand[];
  specs: FilamentSpec[];
  locations: string[];
  defaultFormat: SpoolFormat;
  defaultLocation: string;
  onClose: () => void;
  onBind: (barcode: string, specId: string, alsoAddSpool?: QuickAddOptions) => void;
  onCreateCustomSpecWithBarcode: (barcode: string) => void;
}

export const BindBarcodeModal: React.FC<BindBarcodeModalProps> = ({
  barcode,
  brands,
  specs,
  locations,
  defaultFormat,
  defaultLocation,
  onClose,
  onBind,
  onCreateCustomSpecWithBarcode,
}) => {
  const [specId, setSpecId] = useState('');
  const [format, setFormat] = useState<SpoolFormat>(defaultFormat);
  const [location, setLocation] = useState(defaultLocation);
  const [alsoAdd, setAlsoAdd] = useState(true);

  return (
    <Modal
      title="绑定条码"
      onClose={onClose}
      dismissible={false}
      width={600}
      footer={
        <>
          <Button kind="ghost" className="mr-auto" onClick={() => onCreateCustomSpecWithBarcode(barcode)}>
            新建颜色
          </Button>
          <Button kind="ghost" onClick={onClose}>
            跳过
          </Button>
          <Button
            kind="primary"
            disabled={!specId}
            onClick={() => onBind(barcode, specId, alsoAdd ? { format, location, count: 1 } : undefined)}
          >
            {alsoAdd ? '绑定并入库' : '绑定'}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex items-center gap-2 text-[13px]">
        <span className="text-dim">条码</span>
        <span className="selectable font-mono text-fg">{barcode}</span>
      </div>
      <SpecPicker
        specs={specs}
        brands={brands}
        selectedId={specId}
        onSelect={(s) => setSpecId(s.id)}
        height={270}
      />
      <div className="mt-4 flex h-[34px] items-center justify-between gap-3">
        <Toggle checked={alsoAdd} onChange={setAlsoAdd}>
          同时入库一卷
        </Toggle>
        {alsoAdd && (
          <div className="flex gap-2">
            <Segmented<SpoolFormat>
              label="形式"
              value={format}
              onChange={setFormat}
              options={[
                { value: 'spool', label: FORMAT_LABEL.spool },
                { value: 'refill', label: FORMAT_LABEL.refill },
              ]}
            />
            <select
              aria-label="位置"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="field w-36"
            >
              {locations.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </div>
        )}
      </div>
    </Modal>
  );
};
