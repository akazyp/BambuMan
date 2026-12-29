import { diameterOf, validDiameter } from '@shared/diameter';
import React, { useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, ImagePlus } from 'lucide-react';
import { isValidHex, normalizeHex } from '@shared/colorUtils';
import { userGuide } from '@shared/guidance';
import type {
  AddSpecInput,
  Brand,
  FilamentFinish,
  FilamentSpec,
  LabelDraft,
  MaterialType,
  SpoolFormat,
} from '@shared/types';
import { extractDominantColors, rgbToHex } from '../imageColors';
import { FINISH_LABEL, FINISH_OPTIONS, FORMAT_LABEL, MATERIAL_OPTIONS } from '../labels';
import { DEFAULT_AMOUNT, SPECK_LABEL, defaultSpeck, lookOf, lookToExtra, type Look } from '../look';
import { Spool3D } from './Spool3D';
import { SpoolGlyph } from './SpoolGlyph';
import { Button, Field, Modal, Segmented, Toggle } from './ui';

export interface OcrConfirmDraft {
  diameterMm?: number;
  brandId?: string;
  brandName?: string;
  material: MaterialType;
  series: string;
  colorName: string;
  colorNameEn?: string;
  colorCode?: string;
  colorHex: string;
  secondaryHex?: string;
  finish?: FilamentFinish;
  barcodes: string[];
  netWeightG: number;
  spoolTareG?: number;
  tempNozzle?: string;
  tempBed?: string;
  amsCompatible: boolean;
  extra?: FilamentSpec['extra'];
  format: SpoolFormat;
}

interface AddSpecModalProps {
  brands: Brand[];
  initialBarcode?: string;
  initialBrandId?: string;
  editingSpec?: FilamentSpec;
  ocrDraft?: LabelDraft;
  ocrRawText?: string;
  isOcrConfirm?: boolean;
  defaultFormat?: SpoolFormat;
  onAutoCreateBrand: (brandName: string) => Promise<Brand | null>;
  onClose: () => void;
  onSubmit: (input: AddSpecInput, alsoAddSpool: boolean) => void | Promise<void>;
  onConfirmOcr?: (draft: OcrConfirmDraft) => void | Promise<void>;
  onUpdate: (specId: string, patch: Partial<FilamentSpec>) => void | Promise<void>;
}

type Channel = 'hex' | 'secondaryHex' | 'thirdHex' | 'speck';

/** 按材质给出常用参数，用户改过就不再覆盖 */
const PRESET: Partial<Record<MaterialType, { nozzle: string; bed: string; ams: boolean }>> = {
  PLA: { nozzle: '190-220℃', bed: '50-60℃', ams: true },
  PETG: { nozzle: '230-260℃', bed: '65-75℃', ams: true },
  ABS: { nozzle: '240-270℃', bed: '90-100℃', ams: true },
  ASA: { nozzle: '240-270℃', bed: '90-100℃', ams: true },
  TPU: { nozzle: '220-240℃', bed: '30-35℃', ams: false },
  PC: { nozzle: '260-280℃', bed: '90-110℃', ams: true },
  PA: { nozzle: '270-300℃', bed: '80-100℃', ams: true },
  PVA: { nozzle: '210-230℃', bed: '35-45℃', ams: true },
};

const NEW_BRAND = '__new';
const safeHex = (hex: string) => (isValidHex(hex) ? normalizeHex(hex) : '#888888');

export const AddSpecModal: React.FC<AddSpecModalProps> = ({
  brands,
  initialBarcode,
  initialBrandId,
  editingSpec,
  ocrDraft,
  ocrRawText,
  isOcrConfirm,
  defaultFormat,
  onAutoCreateBrand,
  onClose,
  onSubmit,
  onConfirmOcr,
  onUpdate,
}) => {
  const isEditing = Boolean(editingSpec);
  const isConfirmingOcr = Boolean(isOcrConfirm && !isEditing);
  const src = editingSpec ?? ocrDraft;

  // 标签上识别到、但还没收录的品牌，直接带入“新品牌”
  const detected = ocrDraft?.detectedBrandName;
  const known = detected
    ? brands.find((b) => [b.name, b.shortName].some((n) => n.toLowerCase() === detected.toLowerCase()))
    : undefined;
  const initialBrand =
    editingSpec?.brandId ??
    ocrDraft?.brandId ??
    initialBrandId ??
    known?.id ??
    (detected ? NEW_BRAND : (brands.find((b) => b.id !== 'bambu-lab')?.id ?? brands[0]?.id ?? NEW_BRAND));

  const [brandId, setBrandId] = useState(initialBrand);
  const [newBrand, setNewBrand] = useState(initialBrand === NEW_BRAND ? (detected ?? '') : '');
  const needsMaterial = isConfirmingOcr && ocrDraft?.missing.includes('series') && !ocrDraft.series.trim();
  const [material, setMaterial] = useState<MaterialType | ''>(needsMaterial ? '' : (src?.material ?? 'PLA'));
  const [series, setSeries] = useState(src?.series ?? 'PLA+');
  const [colorName, setColorName] = useState(src?.colorName ?? '');
  const [colorNameEn, setColorNameEn] = useState(src?.colorNameEn ?? '');
  const [diameter, setDiameter] = useState(String(diameterOf(src)));
  const [colorCode, setColorCode] = useState(src?.colorCode ?? '');
  const [netWeightG, setNetWeightG] = useState(String(src?.netWeightG ?? 1000));
  const [spoolTareG, setSpoolTareG] = useState(
    editingSpec?.spoolTareG !== undefined ? String(editingSpec.spoolTareG) : '',
  );
  const [tempNozzle, setTempNozzle] = useState(src?.tempNozzle ?? '190-220℃');
  const [tempBed, setTempBed] = useState(src?.tempBed ?? '50-60℃');
  const [amsCompatible, setAmsCompatible] = useState(src?.amsCompatible ?? true);
  const [format, setFormat] = useState<SpoolFormat>(ocrDraft?.format ?? defaultFormat ?? 'spool');
  const [barcode, setBarcode] = useState(initialBarcode ?? '');
  // 从设置维护色卡时，默认仅建档，不增加实物库存。
  const [alsoAddSpool, setAlsoAddSpool] = useState(!initialBrandId);
  const [saving, setSaving] = useState(false);
  const [paramsTouched, setParamsTouched] = useState(Boolean(src));
  const [seriesTouched, setSeriesTouched] = useState(Boolean(src?.series));

  const pickMaterial = (m: MaterialType) => {
    setMaterial(m);
    if (!seriesTouched) setSeries(m === 'PLA' ? 'PLA+' : m === 'Support' || m === 'Other' ? '' : m);
    const p = PRESET[m];
    if (p && !paramsTouched) {
      setTempNozzle(p.nozzle);
      setTempBed(p.bed);
      setAmsCompatible(p.ams);
    }
  };
  const [error, setError] = useState('');

  // ---------- 外观 ----------
  const [look, setLook] = useState<Look>(() =>
    editingSpec
      ? lookOf(editingSpec)
      : {
          hex: ocrDraft?.colorHex ?? '#3B82F6',
          finish: ocrDraft?.finish ?? 'glossy',
          amount: DEFAULT_AMOUNT,
        },
  );
  // 没手动改过斑点色时，跟着底色自动取一个看得清的
  const [speckTouched, setSpeckTouched] = useState(Boolean(editingSpec?.extra?.speckHex));
  const patchLook = (p: Partial<Look>) => setLook((l) => ({ ...l, ...p }));

  const speckLabel = SPECK_LABEL[look.finish ?? 'glossy'];
  const colorCount = look.secondaryHex ? (look.thirdHex ? 3 : 2) : 1;
  const preview = useMemo<Look>(() => {
    const hex = safeHex(look.hex);
    return {
      ...look,
      hex,
      secondaryHex: look.secondaryHex && safeHex(look.secondaryHex),
      thirdHex: look.thirdHex && safeHex(look.thirdHex),
      speck: speckTouched && look.speck ? safeHex(look.speck) : defaultSpeck(look.finish, hex),
    };
  }, [look, speckTouched]);

  const channels: Array<{ key: Channel; label: string }> = [
    { key: 'hex', label: colorCount > 1 ? '颜色一' : speckLabel ? '底色' : '颜色' },
    ...(colorCount > 1 ? [{ key: 'secondaryHex' as const, label: '颜色二' }] : []),
    ...(colorCount > 2 ? [{ key: 'thirdHex' as const, label: '颜色三' }] : []),
    ...(speckLabel ? [{ key: 'speck' as const, label: `${speckLabel}颜色` }] : []),
  ];
  const [channel, setChannel] = useState<Channel>('hex');
  const activeChannel = channels.some((c) => c.key === channel) ? channel : 'hex';

  const setColor = (key: Channel, hex: string) => {
    if (key === 'speck') setSpeckTouched(true);
    patchLook({ [key]: hex });
  };
  const setCount = (n: number) =>
    patchLook({
      secondaryHex: n > 1 ? (look.secondaryHex ?? '#A855F7') : undefined,
      thirdHex: n > 2 ? (look.thirdHex ?? '#F5A524') : undefined,
    });

  // ---------- 从照片取色 ----------
  const fileRef = useRef<HTMLInputElement | null>(null);
  const photoRef = useRef<HTMLCanvasElement | null>(null);
  const [hasPhoto, setHasPhoto] = useState(false);

  const loadPhoto = (file: File) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // 必须先让画布挂载出来，才能往上画
      flushSync(() => setHasPhoto(true));
      const cv = photoRef.current;
      if (cv) {
        const k = Math.min(1, 520 / Math.max(img.width, img.height));
        cv.width = Math.max(1, Math.round(img.width * k));
        cv.height = Math.max(1, Math.round(img.height * k));
        cv.getContext('2d', { willReadFrequently: true })?.drawImage(img, 0, 0, cv.width, cv.height);
      }
      URL.revokeObjectURL(url);
      // 先按面积自动填一遍，再由用户在照片上点选修正
      const found = extractDominantColors(img, channels.length);
      channels.forEach((c, i) => found[i] && setColor(c.key, found[i]));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError('这张图片打不开，换一张 JPG 或 PNG 试试');
    };
    img.src = url;
  };

  const pickFromPhoto = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const cv = e.currentTarget;
    const box = cv.getBoundingClientRect();
    const x = Math.floor(((e.clientX - box.left) / box.width) * cv.width);
    const y = Math.floor(((e.clientY - box.top) / box.height) * cv.height);
    const s = activeChannel === 'speck' ? 1 : 3;
    // 底色取一小块的平均值，避开噪点；斑点本身很小，只取 1 像素
    const d = cv
      .getContext('2d')!
      .getImageData(Math.max(0, x - (s >> 1)), Math.max(0, y - (s >> 1)), s, s).data;
    let [r, g, b] = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
    }
    const n = d.length / 4;
    setColor(activeChannel, rgbToHex(r / n, g / n, b / n));
  };

  // ---------- 保存 ----------
  const submit = async () => {
    setError('');
    if (!material) {
      setError('请选择材质');
      return;
    }
    if (!series.trim() || !colorName.trim()) {
      setError('还差颜色名称或系列');
      return;
    }
    const brandName = newBrand.trim();
    if (brandId === NEW_BRAND && !brandName) {
      setError('填一下新品牌的名字');
      return;
    }
    const diameterMm = Number(diameter.replace(',', '.'));
    if (!validDiameter(diameterMm)) {
      setError('请核对线径，单位为毫米');
      return;
    }
    const parsedWeight = Number(netWeightG);
    if (!Number.isFinite(parsedWeight) || parsedWeight < 50 || parsedWeight > 10000) {
      setError('单卷净重需要在 50 到 10000 克之间');
      return;
    }
    let parsedTare: number | undefined;
    if (spoolTareG.trim() !== '') {
      parsedTare = Number(spoolTareG);
      if (!Number.isFinite(parsedTare) || parsedTare < 0 || parsedTare > 5000) {
        setError('空盘重量需要在 0 到 5000 克之间');
        return;
      }
    }
    setSaving(true);
    try {
      const code = barcode.trim();
      const extra = lookToExtra(preview, editingSpec?.extra);
      if (isConfirmingOcr && onConfirmOcr) {
        let resolvedBrandId: string | undefined;
        let resolvedBrandName: string | undefined;
        if (brandId === NEW_BRAND) {
          const same = brands.find((b) =>
            [b.name, b.shortName].some((n) => n.toLowerCase() === brandName.toLowerCase()),
          );
          if (same) resolvedBrandId = same.id;
          else resolvedBrandName = brandName;
        } else {
          resolvedBrandId = brandId;
        }
        await onConfirmOcr({
          brandId: resolvedBrandId,
          brandName: resolvedBrandName,
          material,
          series: series.trim(),
          colorName: colorName.trim(),
          colorNameEn: colorNameEn.trim() || undefined,
          colorCode: colorCode.trim() || undefined,
          diameterMm,
          colorHex: preview.hex,
          secondaryHex: preview.secondaryHex,
          finish: preview.finish,
          barcodes: code ? [code] : [],
          netWeightG: Math.round(parsedWeight),
          spoolTareG: parsedTare !== undefined ? Math.round(parsedTare) : undefined,
          tempNozzle: tempNozzle.trim() || undefined,
          tempBed: tempBed.trim() || undefined,
          amsCompatible,
          extra,
          format,
        });
        return;
      }

      let brand = brandId;
      if (brandId === NEW_BRAND) {
        const same = brands.find((b) =>
          [b.name, b.shortName].some((n) => n.toLowerCase() === brandName.toLowerCase()),
        );
        const created = same ?? (await onAutoCreateBrand(brandName));
        if (!created) return;
        brand = created.id;
        // 后续保存若失败，再次提交时不会重复建品牌
        setBrandId(brand);
      }
      const common = {
        brandId: brand,
        material,
        series: series.trim(),
        colorName: colorName.trim(),
        colorNameEn: colorNameEn.trim() || undefined,
        colorCode: colorCode.trim() || undefined,
        diameterMm,
        colorHex: preview.hex,
        finish: preview.finish,
        netWeightG: Math.round(parsedWeight),
        spoolTareG: parsedTare !== undefined ? Math.round(parsedTare) : undefined,
        tempNozzle: tempNozzle.trim() || undefined,
        tempBed: tempBed.trim() || undefined,
        amsCompatible,
        extra,
      };
      if (editingSpec) {
        await onUpdate(editingSpec.id, {
          ...common,
          secondaryHex: preview.secondaryHex ?? '',
          barcodes: code ? Array.from(new Set([...editingSpec.barcodes, code])) : editingSpec.barcodes,
        });
      } else {
        await onSubmit(
          { ...common, secondaryHex: preview.secondaryHex, barcodes: code ? [code] : [] },
          alsoAddSpool,
        );
      }
    } catch (err) {
      setError(userGuide(err, isConfirmingOcr ? 'ocr' : 'database'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={isEditing ? '编辑自定义耗材' : isConfirmingOcr ? '核对识别结果' : '自定义耗材'}
      onClose={onClose}
      onSubmit={() => void submit()}
      width={940}
      dismissible={false}
      footer={
        <>
          {!isEditing && !isConfirmingOcr && (
            <span className="mr-auto">
              <Toggle checked={alsoAddSpool} onChange={setAlsoAddSpool}>
                同时入库一卷
              </Toggle>
            </span>
          )}
          {error && <span className="mr-2 text-[13px] text-danger">{error}</span>}
          <Button kind="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" kind="primary" disabled={saving}>
            {isConfirmingOcr ? '确认并入库' : '保存'}
          </Button>
        </>
      }
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) loadPhoto(f);
        }}
      />
      <div className="grid grid-cols-[430px_1fr] gap-7">
        {/* 左：外观 */}
        <div>
          <div className="relative flex h-[236px] items-center justify-center gap-3 overflow-hidden rounded-lg bg-stage">
            <Spool3D look={preview} size={228} />
            {hasPhoto && (
              <canvas
                ref={photoRef}
                onClick={pickFromPhoto}
                title={`点照片取「${channels.find((c) => c.key === activeChannel)?.label}」`}
                className="max-h-[204px] max-w-[180px] cursor-crosshair rounded-lg"
              />
            )}
          </div>

          <div className="mt-4 grid grid-cols-6 gap-1">
            {FINISH_OPTIONS.map((f: FilamentFinish) => (
              <button
                key={f}
                type="button"
                aria-pressed={look.finish === f}
                onClick={() => patchLook({ finish: f })}
                className={`flex flex-col items-center gap-1.5 rounded-lg pb-1.5 pt-2 text-xs transition ${
                  look.finish === f ? 'bg-white/12 text-fg' : 'text-dim hover:bg-white/6'
                }`}
              >
                <SpoolGlyph
                  {...preview}
                  finish={f}
                  speck={speckTouched && look.finish === f ? preview.speck : defaultSpeck(f, preview.hex)}
                  size={34}
                />
                {FINISH_LABEL[f]}
              </button>
            ))}
          </div>

          <div className="mt-4 flex gap-2">
            <Segmented
              label="颜色数量"
              className="flex-1"
              value={String(colorCount)}
              onChange={(v) => setCount(Number(v))}
              options={[
                { value: '1', label: '单色' },
                { value: '2', label: '双色' },
                { value: '3', label: '三色' },
              ]}
            />
            {colorCount > 1 && (
              <Segmented
                label="多色方式"
                className="flex-1"
                value={look.gradient ? 'g' : 'c'}
                onChange={(v) => patchLook({ gradient: v === 'g' })}
                options={[
                  { value: 'c', label: '拼色', title: '几种颜色并排在同一根丝里，换个角度颜色就变' },
                  { value: 'g', label: '渐变', title: '颜色沿着丝的长度慢慢变化' },
                ]}
              />
            )}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {channels.map((c) => (
              <div
                key={c.key}
                onFocusCapture={() => setChannel(c.key)}
                onPointerDownCapture={() => setChannel(c.key)}
                className={`flex items-center gap-2 rounded-lg p-2 transition ${
                  hasPhoto && activeChannel === c.key ? 'bg-white/10' : 'bg-white/4'
                }`}
              >
                <input
                  type="color"
                  aria-label={c.label}
                  value={preview[c.key] ?? '#888888'}
                  onChange={(e) => setColor(c.key, e.target.value.toUpperCase())}
                  className="h-9 w-9 shrink-0"
                />
                <label className="min-w-0 flex-1">
                  <span className="block text-xs text-dim">{c.label}</span>
                  <input
                    value={(c.key === 'speck' && !speckTouched ? preview.speck : look[c.key]) ?? ''}
                    onChange={(e) => setColor(c.key, e.target.value)}
                    className="w-full bg-transparent font-mono text-[13px] uppercase outline-none"
                  />
                </label>
              </div>
            ))}
          </div>
          {speckLabel && (
            <Field label={`${speckLabel}密度`} className="mt-3">
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round((look.amount ?? DEFAULT_AMOUNT) * 100)}
                onChange={(e) => patchLook({ amount: Number(e.target.value) / 100 })}
                className="slider"
                style={
                  {
                    '--v': (look.amount ?? DEFAULT_AMOUNT) * 100,
                    '--c': preview.speck,
                  } as React.CSSProperties
                }
              />
            </Field>
          )}
          <Button className="mt-3 w-full" onClick={() => fileRef.current?.click()}>
            <ImagePlus className="h-4 w-4" />
            {hasPhoto ? '更换照片' : '从照片取色'}
          </Button>
          {hasPhoto && <p className="mt-2 text-xs text-dim">选中色块后点照片取色（不保存图片）</p>}
        </div>

        {/* 右：信息 */}
        <div className="grid content-start grid-cols-2 gap-3">
          <Field label="颜色名称" className="col-span-2">
            <input
              value={colorName}
              onChange={(e) => setColorName(e.target.value)}
              placeholder="如 云石灰"
              autoFocus
              className="field"
            />
          </Field>
          <Field label="英文名">
            <input
              value={colorNameEn}
              onChange={(e) => setColorNameEn(e.target.value)}
              placeholder="如 Cloud Marble"
              className="field"
            />
          </Field>
          <Field label="厂商色号">
            <input
              value={colorCode}
              onChange={(e) => setColorCode(e.target.value)}
              className="field font-mono"
            />
          </Field>
          <Field label="品牌" className={brandId === NEW_BRAND ? '' : 'col-span-2'}>
            <select value={brandId} onChange={(e) => setBrandId(e.target.value)} className="field">
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
              <option value={NEW_BRAND}>新建品牌…</option>
            </select>
          </Field>
          {brandId === NEW_BRAND && (
            <Field label="新品牌名称">
              <input
                value={newBrand}
                onChange={(e) => setNewBrand(e.target.value)}
                placeholder="输入品牌名"
                className="field"
              />
            </Field>
          )}
          <Field label="材质">
            <select
              value={material}
              onChange={(e) => pickMaterial(e.target.value as MaterialType)}
              className="field"
            >
              {!material && (
                <option value="" disabled>
                  选择材质
                </option>
              )}
              {MATERIAL_OPTIONS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Field>
          <Field label="线径 (mm)">
            <input
              className="field num"
              list="known-diameters"
              inputMode="decimal"
              value={diameter}
              onChange={(e) => setDiameter(e.target.value)}
            />
            <datalist id="known-diameters">
              <option value="1.75" />
              <option value="2.85" />
              <option value="3.00" />
            </datalist>
          </Field>
          <Field label="系列" className="col-span-2">
            <input
              value={series}
              onChange={(e) => {
                setSeries(e.target.value);
                setSeriesTouched(true);
              }}
              placeholder="如 PLA Marble"
              className="field"
            />
          </Field>
          {isConfirmingOcr && (
            <>
              <Field label="净重 (g)">
                <input
                  type="number"
                  value={netWeightG}
                  onChange={(e) => setNetWeightG(e.target.value)}
                  className="field num"
                />
              </Field>
              <Field label="包装">
                <Segmented<SpoolFormat>
                  label="包装"
                  className="w-full"
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: 'spool', label: FORMAT_LABEL.spool },
                    { value: 'refill', label: FORMAT_LABEL.refill },
                  ]}
                />
              </Field>
            </>
          )}
          <details
            className="group col-span-2 mt-1 rounded-lg bg-white/4 px-3.5"
            open={Boolean(initialBarcode)}
          >
            <summary className="flex h-11 list-none items-center gap-2 text-[13px]">
              打印参数和重量
              <span className="num ml-auto truncate text-xs text-dim group-open:hidden">
                {tempNozzle}，{netWeightG} g
                {Number(diameter.replace(',', '.')) === 1.75 && amsCompatible ? '' : '，不进 AMS'}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-dim transition-transform group-open:rotate-180 group-open:ml-auto" />
            </summary>
            <div className="grid grid-cols-2 gap-3 pb-3.5">
              <Field label="喷嘴温度">
                <input
                  value={tempNozzle}
                  onChange={(e) => (setParamsTouched(true), setTempNozzle(e.target.value))}
                  className="field num"
                />
              </Field>
              <Field label="热床温度">
                <input
                  value={tempBed}
                  onChange={(e) => (setParamsTouched(true), setTempBed(e.target.value))}
                  className="field num"
                />
              </Field>
              {!isConfirmingOcr && (
                <Field label="净重 (g)">
                  <input
                    type="number"
                    value={netWeightG}
                    onChange={(e) => setNetWeightG(e.target.value)}
                    className="field num"
                  />
                </Field>
              )}
              <Field label="空盘重量 (g)">
                <input
                  type="number"
                  value={spoolTareG}
                  onChange={(e) => setSpoolTareG(e.target.value)}
                  placeholder="按品牌默认"
                  className="field num"
                />
              </Field>
              <Field label={isEditing ? '追加条码' : '包装条码'} className="col-span-2">
                <input
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  className="field font-mono"
                />
              </Field>
              <div className="col-span-2 pt-1">
                <Toggle
                  disabled={Number(diameter.replace(',', '.')) !== 1.75}
                  checked={Number(diameter.replace(',', '.')) === 1.75 && amsCompatible}
                  onChange={(v) => (setParamsTouched(true), setAmsCompatible(v))}
                >
                  可以放进 AMS
                </Toggle>
              </div>
            </div>
          </details>
          {ocrRawText && (
            <details className="col-span-2 rounded-lg bg-white/5 px-3.5 py-2.5 text-[13px]">
              <summary className="text-dim">识别原文</summary>
              <pre className="mt-2 max-h-24 overflow-y-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-dim">
                {ocrRawText}
              </pre>
            </details>
          )}
        </div>
      </div>
    </Modal>
  );
};
