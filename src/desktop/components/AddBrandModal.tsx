import React, { useState } from 'react';
import type { AddBrandInput, Brand } from '@shared/types';
import { codeKey, matchBrand } from '@shared/colorCodes';
import { userGuide } from '@shared/guidance';
import { Button, Field, Modal } from './ui';

interface AddBrandModalProps {
  brands: Brand[];
  brand?: Brand;
  onClose: () => void;
  onSubmit: (input: AddBrandInput) => Promise<void>;
}

export const AddBrandModal: React.FC<AddBrandModalProps> = ({ brands, brand, onClose, onSubmit }) => {
  const [name, setName] = useState(brand?.name ?? '');
  const [shortName, setShortName] = useState(brand?.shortName ?? '');
  const [tare, setTare] = useState(String(brand?.defaultSpoolTareG ?? 200));
  const [website, setWebsite] = useState(brand?.website ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const grams = Number(tare);
  const invalid = !tare.trim() || !Number.isInteger(grams) || grams < 0 || grams > 5000;
  const others = brands.filter((b) => b.id !== brand?.id);
  const duplicate = [name, shortName].some(
    (v, i) =>
      codeKey(v) && codeKey(v) !== codeKey(i ? brand?.shortName : brand?.name) && matchBrand(others, v),
  );
  const problem = duplicate
    ? '已有同名品牌或简称，请换一个名称。'
    : invalid
      ? '空盘重请填写 0 到 5000 之间的整数克数。'
      : '';
  const save = async () => {
    if (saving || problem || !name.trim()) return;
    setSaving(true);
    try {
      await onSubmit({
        name: name.trim(),
        shortName: shortName.trim() || name.trim(),
        defaultSpoolTareG: grams,
        website: website.trim() || undefined,
      });
    } catch (err) {
      setError(userGuide(err, 'database'));
    } finally {
      setSaving(false);
    }
  };
  const close = () => {
    if (!saving) onClose();
  };

  return (
    <Modal
      title={brand ? '编辑品牌' : '新品牌'}
      onClose={close}
      onSubmit={() => void save()}
      width={460}
      footer={
        <>
          <Button kind="ghost" onClick={close} disabled={saving}>
            取消
          </Button>
          <Button type="submit" kind="primary" disabled={saving || !!problem || !name.trim()}>
            {brand ? '保存' : '添加'}
          </Button>
        </>
      }
    >
      <div className="space-y-4" onChange={() => setError('')}>
        <Field label="品牌全称">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如 天瑞 Tinmorry"
            autoFocus
            className="field"
          />
        </Field>
        <Field label="简称">
          <input
            value={shortName}
            onChange={(e) => setShortName(e.target.value)}
            placeholder="留空时显示全称"
            className="field"
          />
        </Field>
        <Field label="官网（选填）">
          <input
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            placeholder="https://"
            className="field"
          />
        </Field>
        {!brand && (
          <Field label="默认空盘重（克）">
            <input
              type="number"
              min="0"
              max="5000"
              step="1"
              value={tare}
              onChange={(e) => setTare(e.target.value)}
              className="field num"
            />
          </Field>
        )}
        {(problem || error) && (
          <p role="alert" className="text-[13px] text-danger">
            {problem || error}
          </p>
        )}
      </div>
    </Modal>
  );
};
