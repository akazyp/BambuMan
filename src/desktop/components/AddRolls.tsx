import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import type { SpoolFormat } from '@shared/types';
import { FORMAT_LABEL } from '../labels';
import type { Look } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import { splitPlaces } from './PlacePicker';
import { Button, Stepper } from './ui';

interface AddRollsProps {
  look: Look;
  locations: string[];
  defaultLocation: string;
  onAdd: (format: SpoolFormat, count: number, location: string) => void;
}

/** 入库面板：几卷、放哪、哪种形式。详情侧板与耗材目录共用 */
export const AddRolls: React.FC<AddRollsProps> = ({ look, locations, defaultLocation, onAdd }) => {
  const [count, setCount] = useState(1);
  const [location, setLocation] = useState(defaultLocation);
  // 新料先入货架；AMS 槽位一格一卷，由装机操作负责
  const { shelves } = splitPlaces(locations);
  const options = shelves.includes(location) ? shelves : [location, ...shelves];
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Stepper value={count} onChange={setCount} min={1} max={50} label="入库卷数" />
        <select
          aria-label="放在哪里"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          className="field min-w-0 flex-1"
        >
          {options.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(['spool', 'refill'] as const).map((f) => (
          <Button
            key={f}
            className="h-11 justify-start px-2.5"
            onClick={() => {
              onAdd(f, count, location);
              setCount(1);
            }}
          >
            <SpoolGlyph {...look} format={f} size={28} />
            {FORMAT_LABEL[f]}
            <span className="num ml-auto inline-flex items-center gap-0.5 text-accent">
              <Plus className="h-3.5 w-3.5" />
              {count}
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
};
