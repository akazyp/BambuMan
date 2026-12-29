import { productLabels } from '@shared/productLabels';
import { diameterOf, validDiameter } from '@shared/diameter';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Check, Loader2, Minus, Plus, Search, X } from 'lucide-react';
import type {
  FilamentFinish,
  LabelConfirmInput,
  MaterialType,
  MobileCatalogBrand,
  MobileCatalogColor,
  MobileCatalogPayload,
  MobileCatalogSeries,
  SpoolFormat,
} from '@shared/types';
import { codeKey, isColorCode, matchBrand } from '@shared/colorCodes';
import { normalizeHex } from '@shared/colorUtils';
import type { ConfirmSession } from '../types';
import { MobileApiError, formatSpoolType, formatWeightLabel } from '../api';
import { SpoolGlyph } from '../../desktop/components/SpoolGlyph';
import { FINISH_LABEL, isDarkHex } from '../../desktop/labels';

interface ConfirmSheetProps {
  session: ConfirmSession;
  connected: boolean;
  catalog: MobileCatalogPayload | null;
  catalogLoading: boolean;
  onSubmit: (input: LabelConfirmInput) => Promise<void>;
  onSkip: () => void;
}

const MATERIAL_CHIPS: MaterialType[] = [
  'PLA',
  'PETG',
  'ABS',
  'ASA',
  'TPU',
  'PA',
  'PC',
  'PET',
  'PPS',
  'PVA',
  'PVB',
  'CoPE',
  'Support',
  'Other',
];

const FINISH_CHIPS: FilamentFinish[] = [
  'glossy',
  'matte',
  'silk',
  'metallic',
  'sparkle',
  'translucent',
  'cf',
  'gf',
  'wood',
  'marble',
  'glow',
];

const WEIGHT_PRESETS = [
  { grams: 250, label: '250g' },
  { grams: 500, label: '500g' },
  { grams: 1000, label: '1kg' },
  { grams: 2000, label: '2kg' },
  { grams: 3000, label: '3kg' },
];

const QUICK_COLORS: Array<{ name: string; hex: string }> = [
  { name: '白色', hex: '#F3F4F6' },
  { name: '黑色', hex: '#1C1E21' },
  { name: '灰色', hex: '#8A8F98' },
  { name: '红色', hex: '#DC2626' },
  { name: '橙色', hex: '#F97316' },
  { name: '黄色', hex: '#FACC15' },
  { name: '绿色', hex: '#16A34A' },
  { name: '青色', hex: '#06B6D4' },
  { name: '蓝色', hex: '#2563EB' },
  { name: '紫色', hex: '#9333EA' },
  { name: '粉色', hex: '#EC4899' },
  { name: '棕色', hex: '#92400E' },
];

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export const ConfirmSheet: React.FC<ConfirmSheetProps> = ({
  session,
  connected,
  catalog,
  catalogLoading,
  onSubmit,
  onSkip,
}) => {
  const { draft, mode } = session;
  const manual = mode === 'manual';
  const selected = manual && Boolean(draft.specId);
  const [diameterText, setDiameter] = useState(String(diameterOf(draft)));
  const diameterMm = Number(diameterText.replace(',', '.'));
  const [colorCode, setColorCode] = useState(draft.colorCode ?? '');
  const brands = useMemo(() => catalog?.brands ?? [], [catalog]);

  const initialBrandName = useMemo(() => {
    if (draft.brandId) {
      const found = brands.find((b) => b.id === draft.brandId);
      if (found) return found.shortName || found.name;
    }
    if (draft.detectedBrandName?.trim()) return draft.detectedBrandName.trim();
    return '';
  }, [brands, draft.brandId, draft.detectedBrandName]);

  const [specId, setSpecId] = useState<string | undefined>(draft.specId);
  const [brandId, setBrandId] = useState<string | undefined>(draft.brandId);
  const [brandName, setBrandName] = useState<string>(initialBrandName);
  // 首次确认且系列完全没拍到时，不预选材质，避免默认 PLA 误导；已填、记忆与修改场景保持原逻辑
  const seriesNotCaptured =
    mode !== 'edit' && !draft.series?.trim() && (draft.missing ?? []).includes('series');
  const [material, setMaterial] = useState<MaterialType | ''>(
    seriesNotCaptured ? '' : draft.material || 'PLA',
  );
  const [series, setSeries] = useState<string>(draft.series || '');
  const [colorName, setColorName] = useState<string>(draft.colorName || '');
  const [colorNameEn, setColorNameEn] = useState<string | undefined>(draft.colorNameEn);
  const [colorHex, setColorHex] = useState<string>(normalizeHex(draft.colorHex || '#888888'));
  const [secondaryHex, setSecondaryHex] = useState<string | undefined>(
    session.secondaryHex ? normalizeHex(session.secondaryHex) : undefined,
  );
  const [finish, setFinish] = useState<FilamentFinish>(draft.finish || 'glossy');
  const [netWeightG, setNetWeightG] = useState<number>(
    draft.netWeightG && draft.netWeightG >= 50 ? Math.round(draft.netWeightG) : 1000,
  );
  const [weightInput, setWeightInput] = useState<string>(
    String(draft.netWeightG && draft.netWeightG >= 50 ? Math.round(draft.netWeightG) : 1000),
  );
  const [format, setFormat] = useState<SpoolFormat>(session.initialFormat);
  const [count, setCount] = useState<number>(Math.max(1, session.initialCount));
  const [colorFilter, setColorFilter] = useState<string>('');
  const [touched, setTouched] = useState({ brand: false, series: false, color: false });
  const [weightInvalid, setWeightInvalid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  type Field = 'brand' | 'series' | 'color';
  const [expanded, setExpanded] = useState<Field | null>(manual && !selected && !material ? 'series' : null);
  const toggleList = (field: Field, title: string, accessible?: string) => (
    <button
      type="button"
      aria-expanded={expanded === field}
      aria-label={accessible ?? title}
      aria-controls={expanded === field ? 'pick-' + field : undefined}
      onClick={() => setExpanded((current) => (current === field ? null : field))}
    >
      {title}
      <ChevronDown size={14} aria-hidden="true" className={expanded === field ? 'rotate-180' : ''} />
    </button>
  );
  const fieldTone = (needsAttention: boolean) =>
    'text-sm font-medium ' + (needsAttention ? 'text-amber-300' : 'text-dim');
  const focusField = (element: string) => {
    const field = bodyRef.current?.querySelector<HTMLElement>(element);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
  };
  const submittingRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // 如果目录在抽屉打开后才加载回来，且品牌有 brandId 但名字还是空的，自动补上展示名（不清 specId）
  useEffect(() => {
    if (!brandId || brandName.trim() || brands.length === 0) return;
    const found = brands.find((b) => b.id === brandId);
    if (found) setBrandName(found.shortName || found.name);
  }, [brandId, brandName, brands]);

  // 当前选中的目录品牌
  const selectedCatalogBrand: MobileCatalogBrand | undefined = useMemo(() => {
    if (brandId) {
      const byId = brands.find((b) => b.id === brandId);
      if (byId) return byId;
    }
    if (brandName.trim()) {
      return matchBrand(brands, brandName);
    }
    return undefined;
  }, [brandId, brandName, brands]);

  // 当前品牌下的系列列表（当前材质优先排前，其余也在后面可见，方便切换）
  const brandSeriesList: MobileCatalogSeries[] = useMemo(() => {
    if (!selectedCatalogBrand) return [];
    const matching = selectedCatalogBrand.series.filter((s) => s.material === material);
    const others = selectedCatalogBrand.series.filter((s) => s.material !== material);
    return [...matching, ...others];
  }, [selectedCatalogBrand, material]);

  // 当前选中的目录系列
  const selectedCatalogSeries: MobileCatalogSeries | undefined = useMemo(() => {
    if (!selectedCatalogBrand || !series.trim()) return undefined;
    return (
      selectedCatalogBrand.series.find((s) => sameText(s.name, series) && s.material === material) ??
      selectedCatalogBrand.series.find((s) => sameText(s.name, series))
    );
  }, [selectedCatalogBrand, series, material]);

  // 当前系列下的可选颜色（支持关键字筛选）
  const visibleCatalogColors: MobileCatalogColor[] = useMemo(() => {
    const colors = selectedCatalogSeries?.colors ?? [];
    const q = colorFilter.trim().toLowerCase();
    if (!q) return colors;
    return colors.filter(
      (c) =>
        codeKey(c.colorCode).includes(codeKey(q)) ||
        c.colorName.toLowerCase().includes(q) ||
        (c.colorNameEn?.toLowerCase().includes(q) ?? false),
    );
  }, [selectedCatalogSeries, colorFilter]);

  // missing 字段即使带有猜测默认值也保持高亮提示，直到用户手动选择或编辑
  const missingSet = useMemo(() => new Set(draft.missing ?? []), [draft.missing]);
  const needBrand = missingSet.has('brand') && !touched.brand;
  const needSeries = missingSet.has('series') && !touched.series;
  const needColor = missingSet.has('color') && !touched.color;
  const needs = [needBrand && '品牌', needSeries && '系列', needColor && '颜色'].filter(Boolean).join('、');
  const selectedColor = selectedCatalogSeries?.colors.find((c) => c.id === specId);
  const matchesSelection = !!specId && diameterMm === diameterOf(selectedColor ?? draft);
  const fromDraft = !touched.brand && !touched.series && !touched.color && diameterMm === diameterOf(draft);

  // 品牌变更：必须清掉过期 specId
  const clearCatalogCode = () => {
    const origin = selectedCatalogSeries?.colors.find((c) => c.id === specId);
    if (origin?.colorCode && codeKey(origin.colorCode) === codeKey(colorCode)) setColorCode('');
  };
  const handlePickBrand = (brand: MobileCatalogBrand) => {
    setBrandId(brand.id);
    setBrandName(brand.shortName || brand.name);
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    setColorFilter('');
    setTouched((t) => ({ ...t, brand: true }));
    setFormError('');
    if (series.trim()) {
      const matchedSeries = brand.series.find((s) => sameText(s.name, series));
      if (matchedSeries) {
        setSeries(matchedSeries.name);
        setMaterial(matchedSeries.material);
      }
    }
  };

  const handleBrandInput = (value: string) => {
    setBrandName(value);
    const matched = matchBrand(brands, value);
    setBrandId(matched?.id);
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    setColorFilter('');
    setTouched((t) => ({ ...t, brand: true }));
    setFormError('');
  };

  // 材质变更：必须清掉过期 specId
  const handlePickMaterial = (nextMat: MaterialType) => {
    if (
      !series.trim() ||
      series === material ||
      (material && material !== nextMat && series.toUpperCase().startsWith(material.toUpperCase()))
    )
      setSeries(nextMat);
    setMaterial(nextMat);
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    setTouched((t) => ({ ...t, series: true }));
    setFormError('');
  };

  // 系列变更：必须清掉过期 specId
  const handlePickSeries = (ser: MobileCatalogSeries) => {
    setSeries(ser.name);
    setMaterial(ser.material);
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    setColorFilter('');
    setTouched((t) => ({ ...t, series: true }));
    setFormError('');
  };

  const handleSeriesInput = (value: string) => {
    setSeries(value);
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    setTouched((t) => ({ ...t, series: true }));
    setFormError('');
  };

  // 点选目录颜色：绑定精确 specId 及全套外观
  const handlePickCatalogColor = (color: MobileCatalogColor) => {
    setSpecId(color.id);
    setDiameter(String(diameterOf(color)));
    if (selectedCatalogBrand) {
      setBrandId(selectedCatalogBrand.id);
      setBrandName(selectedCatalogBrand.shortName || selectedCatalogBrand.name);
    }
    if (selectedCatalogSeries) {
      setSeries(selectedCatalogSeries.name);
      setMaterial(selectedCatalogSeries.material);
    }
    setColorCode(
      color.colorCode ||
        color.labelCode ||
        (selectedCatalogSeries?.colors.find((c) => c.id === specId)?.colorCode ? '' : colorCode),
    );
    setColorName(color.colorName);
    setColorNameEn(color.colorNameEn);
    setColorHex(normalizeHex(color.colorHex));
    setSecondaryHex(color.secondaryHex ? normalizeHex(color.secondaryHex) : undefined);
    if (color.finish) setFinish(color.finish);
    setTouched((t) => ({ ...t, color: true }));
    setFormError('');
  };

  // 手改颜色名：必须清掉过期 specId
  const handleColorNameInput = (value: string) => {
    setColorName(value);
    if (manual && !selected) {
      const known = QUICK_COLORS.find((c) => sameText(c.name, value));
      if (known) setColorHex(known.hex);
    }
    setColorNameEn(undefined);
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    setTouched((t) => ({ ...t, color: true }));
    setFormError('');
  };

  // 手改色值：必须清掉过期 specId；点快捷色点时同步更新颜色名，防止复用库里同名色
  const handleColorHexChange = (hex: string, quickLabel?: string) => {
    setColorHex(normalizeHex(hex));
    clearCatalogCode();
    setSpecId(undefined);
    setSecondaryHex(undefined);
    if (quickLabel) {
      setColorName(quickLabel);
      setColorNameEn(undefined);
    }
    setTouched((t) => ({ ...t, color: true }));
    setFormError('');
  };

  // 改质感：清掉过期 specId
  const handlePickFinish = (nextFinish: FilamentFinish) => {
    setFinish(nextFinish);
    clearCatalogCode();
    setSpecId(undefined);
    setFormError('');
  };

  const handlePickWeight = (grams: number) => {
    setNetWeightG(grams);
    setWeightInput(String(grams));
    setWeightInvalid(false);
    setFormError('');
  };

  const handleWeightInputChange = (raw: string) => {
    const cleaned = raw.replace(/[^\d]/g, '').slice(0, 5);
    setWeightInput(cleaned);
    setWeightInvalid(false);
    setFormError('');
    if (/^\d+$/.test(cleaned)) {
      const parsed = Number(cleaned);
      if (parsed >= 50 && parsed <= 10000) {
        setNetWeightG(parsed);
      }
    }
  };

  const handleConfirm = async () => {
    if (!connected || submittingRef.current) return;

    const trimmedBrand = brandName.trim();
    const trimmedSeries = series.trim();
    const trimmedColor = colorName.trim();

    if (!validDiameter(diameterMm)) {
      setFormError('请核对线径，单位为毫米');
      focusField('#diameter');
      return;
    }
    if (colorCode.trim() && !isColorCode(colorCode)) {
      setFormError('请核对色号，或留空');
      focusField('[aria-label="厂商色号"]');
      return;
    }
    if (!trimmedBrand && !brandId) {
      setFormError('请选择或填写品牌');
      focusField('#confirm-brand-input');
      return;
    }
    if (!material) {
      setFormError('请选择材质');
      setExpanded('series');
      focusField('[aria-label="选择材质和系列"]');
      return;
    }
    if (!trimmedSeries) {
      setFormError('请填写系列名称');
      focusField('#confirm-series-input');
      return;
    }
    if (!trimmedColor) {
      setFormError('请选择或填写颜色名称');
      focusField('#confirm-color-input');
      return;
    }

    const trimmedWeight = weightInput.trim();
    const parsedWeight = /^\d+$/.test(trimmedWeight) ? Number(trimmedWeight) : NaN;
    if (!Number.isInteger(parsedWeight) || parsedWeight < 50 || parsedWeight > 10000) {
      setWeightInvalid(true);
      setFormError('净重请填写 50 到 10000 之间的整数（克）');
      focusField('[aria-label="自定义净重克数"]');
      return;
    }
    const safeWeight = parsedWeight;

    submittingRef.current = true;
    setSubmitting(true);
    setFormError('');

    const payload: LabelConfirmInput = {
      scanId: session.scanId,
      ...(matchesSelection ? { specId } : {}),
      diameterMm,
      ...(brandId ? { brandId } : {}),
      brandName: trimmedBrand || selectedCatalogBrand?.shortName || selectedCatalogBrand?.name,
      material,
      series: trimmedSeries,
      colorName: trimmedColor,
      colorCode: colorCode.trim() || undefined,
      ...(colorNameEn ? { colorNameEn } : {}),
      colorHex: normalizeHex(colorHex),
      ...(secondaryHex ? { secondaryHex: normalizeHex(secondaryHex) } : {}),
      finish,
      netWeightG: safeWeight,
      tempNozzle: selectedColor?.tempNozzle ?? (fromDraft ? draft.tempNozzle : undefined),
      tempBed: selectedColor?.tempBed ?? (fromDraft ? draft.tempBed : undefined),
      amsCompatible:
        diameterMm !== 1.75 || material === 'TPU'
          ? false
          : (selectedColor?.amsCompatible ?? (fromDraft ? draft.amsCompatible : false)),
      format,
      count,
      ...(mode === 'edit' && session.replaceSpoolIds?.length
        ? { replaceSpoolIds: session.replaceSpoolIds }
        : {}),
    };

    try {
      await onSubmit(payload);
    } catch (err) {
      const msg =
        err instanceof MobileApiError && err.userMessage
          ? err.userMessage
          : '入库没成功，请检查连接后再试一次';
      setFormError(msg);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const trimmedWeightLive = weightInput.trim();
  const validLiveWeight =
    /^\d+$/.test(trimmedWeightLive) && Number(trimmedWeightLive) >= 50 && Number(trimmedWeightLive) <= 10000
      ? Number(trimmedWeightLive)
      : null;

  const summaryTitle = [
    brandName.trim() || '待选品牌',
    series.trim() || '待选系列',
    colorName.trim() || '待填颜色',
  ].join(' · ');

  const fixedCode = selectedColor?.colorCode;
  const product = selectedColor?.product;
  const codeField = (
    <label className="flex min-h-11 items-center gap-3 rounded-lg bg-stage px-3 ring-1 ring-white/10 focus-within:ring-accent">
      <span className="shrink-0 text-sm text-dim">厂商色号</span>
      <input
        aria-label="厂商色号"
        maxLength={40}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={colorCode}
        placeholder="选填"
        className="num min-w-0 flex-1 bg-transparent text-right text-base outline-none"
        onChange={(e) => {
          setColorCode(e.target.value);
          if (!selected && codeKey(e.target.value) !== codeKey(draft.colorCode)) setSpecId(undefined);
          setFormError('');
        }}
      />
    </label>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'edit' ? '修改入库信息' : '确认耗材信息'}
      className="mobile-dialog fixed inset-0 z-50 flex items-end justify-center bg-black/70"
    >
      <div
        className="a-sheet confirm-sheet flex max-h-[min(90dvh,var(--sheet-height,100dvh))] w-full max-w-[480px] flex-col rounded-t-2xl border-t border-white/12 bg-[#131417]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 实时料卷预览 */}
        <div className="shrink-0 border-b border-white/8 px-4 pb-3 pt-2.5">
          <div className="flex items-center gap-3">
            <SpoolGlyph
              hex={colorHex}
              secondaryHex={secondaryHex}
              finish={finish}
              format={format}
              size={48}
            />

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-dim">
                  {mode === 'edit' ? '修改入库' : manual && !selected ? '新建规格' : '核对入库'}
                </span>
                {!selected &&
                  !manual &&
                  (needs ? (
                    <span role="status" className="text-xs font-medium text-amber-300">
                      请核对{needs}
                    </span>
                  ) : (
                    matchesSelection && (
                      <span className="inline-flex items-center gap-1 text-xs text-green-400">
                        <Check size={12} />
                        已匹配目录
                      </span>
                    )
                  ))}
                {!needs && draft.learned && mode === 'confirm' && (
                  <span className="text-xs text-dim">· 已按上次确认填写</span>
                )}
              </div>

              <div
                className={
                  selected
                    ? 'mt-1 line-clamp-2 break-all text-base font-bold'
                    : 'mt-1 truncate text-sm font-bold text-fg'
                }
              >
                {summaryTitle}
              </div>
              <div className="mt-0.5 text-xs text-[#a9adb5]">
                {validDiameter(diameterMm) ? diameterMm + ' mm · ' : ''}
                {formatSpoolType(format)} ·{' '}
                {validLiveWeight ? formatWeightLabel(validLiveWeight) : '待填净重'} ×{' '}
                <span className="num font-semibold text-[#f2f3f5]">{count}</span> 卷
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              aria-label={mode === 'edit' ? '取消修改' : manual ? '返回选款' : '跳过'}
              onClick={onSkip}
              data-close-sheet
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/8 text-[#a9adb5] active:scale-95 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 中部可滚动单手表单 */}
        <div ref={bodyRef} className="min-h-0 flex-1 divide-y divide-white/10 overflow-y-auto px-4">
          {selected ? (
            <div className="py-3">
              {fixedCode ? (
                <div className="flex justify-between gap-2 text-sm">
                  <span className="shrink-0 text-dim">厂商色号</span>
                  <strong className="num break-all">{draft.colorCode}</strong>
                </div>
              ) : (
                codeField
              )}
              {product && (
                <div className="mt-2 space-y-1 text-[13px] text-dim">
                  <div className="num flex flex-wrap justify-between gap-x-2 break-all">
                    {productLabels(product, fixedCode).map((label) => (
                      <span key={label}>{label}</span>
                    ))}
                    {product.barcode && <span>条码 {product.barcode}</span>}
                  </div>
                  {(selectedColor.tempNozzle || selectedColor.tempBed) && (
                    <div className="num flex flex-wrap justify-between gap-x-2">
                      {selectedColor.tempNozzle && <span>喷嘴 {selectedColor.tempNozzle}</span>}
                      {selectedColor.tempBed && <span>热床 {selectedColor.tempBed}</span>}
                    </div>
                  )}
                  <div className="flex flex-wrap justify-between gap-x-2">
                    <span>AMS · {product.amsStatus}</span>
                    {selectedColor.colorRef && <span>参考色值</span>}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              <section className="space-y-2 py-3" aria-label="耗材信息">
                <div className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-2">
                  <label htmlFor="confirm-brand-input" className={fieldTone(needBrand)}>
                    品牌
                  </label>
                  <div className="confirm-field">
                    <input
                      id="confirm-brand-input"
                      value={brandName}
                      placeholder="输入品牌名"
                      onChange={(e) => handleBrandInput(e.target.value)}
                      autoComplete="off"
                      aria-invalid={needBrand}
                    />
                    {brands.length > 0 && toggleList('brand', '选品牌')}
                  </div>
                </div>
                {expanded === 'brand' && (
                  <div className="confirm-choices" id="pick-brand">
                    {brands.map((b) => (
                      <button
                        key={b.id}
                        aria-pressed={selectedCatalogBrand?.id === b.id}
                        type="button"
                        onClick={() => {
                          handlePickBrand(b);
                          setExpanded(null);
                        }}
                      >
                        {b.shortName || b.name}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-2">
                  <label htmlFor="confirm-series-input" className={fieldTone(needSeries)}>
                    系列
                  </label>
                  <div className="confirm-field">
                    <input
                      id="confirm-series-input"
                      value={series}
                      placeholder="输入系列，如 PLA+"
                      onChange={(e) => handleSeriesInput(e.target.value)}
                      autoComplete="off"
                      aria-invalid={needSeries}
                    />
                    {toggleList('series', material || '材质', '选择材质和系列')}
                  </div>
                </div>
                {expanded === 'series' && (
                  <div className="space-y-2 py-1" id="pick-series">
                    <div className="confirm-choices" role="group" aria-label="材质">
                      {MATERIAL_CHIPS.map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={material === m}
                          onClick={() => handlePickMaterial(m)}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                    {brandSeriesList.length > 0 && (
                      <div className="confirm-choices" role="group" aria-label="目录系列">
                        {brandSeriesList.map((ser) => (
                          <button
                            key={ser.material + '-' + ser.name}
                            type="button"
                            aria-pressed={sameText(ser.name, series) && ser.material === material}
                            onClick={() => {
                              handlePickSeries(ser);
                              setExpanded(null);
                            }}
                          >
                            {ser.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-2">
                  <label htmlFor="confirm-color-input" className={fieldTone(needColor)}>
                    颜色
                  </label>
                  <div className="confirm-field">
                    <input
                      aria-label="选择颜色色块"
                      type="color"
                      value={colorHex}
                      onChange={(e) => handleColorHexChange(e.target.value)}
                    />
                    <input
                      id="confirm-color-input"
                      value={colorName}
                      onChange={(e) => handleColorNameInput(e.target.value)}
                      placeholder="输入颜色名"
                      aria-invalid={needColor}
                      autoComplete="off"
                    />
                    {toggleList('color', '调色', '选择颜色与表面质感')}
                  </div>
                </div>
                {expanded === 'color' && (
                  <div className="pb-2 pt-1" id="pick-color">
                    {/* 目录色块选择器 */}
                    {selectedCatalogSeries && selectedCatalogSeries.colors.length > 0 && (
                      <div className="mb-2.5">
                        {selectedCatalogSeries.colors.length > 10 && (
                          <div className="relative mb-2">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
                            <input
                              aria-label="筛选目录颜色"
                              value={colorFilter}
                              onChange={(e) => setColorFilter(e.target.value)}
                              placeholder={`筛颜色（${selectedCatalogSeries.colors.length}）`}
                              className="h-11 w-full rounded-lg bg-[#131417] pl-8 pr-3 text-xs text-white outline-none ring-1 ring-white/8 placeholder:text-faint focus:ring-white/25"
                            />
                          </div>
                        )}

                        <div className="max-h-36 overflow-y-auto p-0.5">
                          {visibleCatalogColors.length === 0 ? (
                            <div className="py-2.5 text-center text-[11px] text-faint">
                              未找到匹配色，请在上方输入颜色名
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {visibleCatalogColors.map((c) => {
                                const active = specId === c.id;
                                const dark = isDarkHex(c.colorHex);
                                return (
                                  <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => {
                                      handlePickCatalogColor(c);
                                      setExpanded(null);
                                    }}
                                    aria-pressed={active}
                                    className={`inline-flex h-11 max-w-full items-center gap-1.5 rounded-lg px-2.5 text-xs transition active:scale-95 ${
                                      active
                                        ? 'bg-[#14c65a]/22 font-semibold text-white ring-1 ring-[#14c65a]'
                                        : 'bg-[#26282d] text-[#d4d7dd] ring-1 ring-white/6'
                                    }`}
                                  >
                                    <span
                                      className={`h-3.5 w-3.5 shrink-0 rounded-full ${
                                        dark ? 'ring-1 ring-white/45' : 'ring-1 ring-black/20'
                                      }`}
                                      style={
                                        c.secondaryHex
                                          ? {
                                              background: `linear-gradient(135deg, ${c.colorHex} 0% 50%, ${c.secondaryHex} 50% 100%)`,
                                            }
                                          : { backgroundColor: c.colorHex }
                                      }
                                    />
                                    <span className="truncate">
                                      {c.colorName}
                                      {diameterOf(c) !== 1.75 ? ' · ' + diameterOf(c) + ' mm' : ''}
                                      {c.colorCode ? ' · ' + c.colorCode : ''}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="flex gap-1 overflow-x-auto py-1" aria-label="常用颜色" role="group">
                      {QUICK_COLORS.map((qc) => (
                        <button
                          key={qc.hex}
                          type="button"
                          className="grid size-11 shrink-0 place-items-center rounded-lg bg-white/5"
                          aria-label={qc.name}
                          aria-pressed={!specId && sameText(colorHex, qc.hex)}
                          onClick={() => handleColorHexChange(qc.hex, qc.name)}
                        >
                          <span
                            className="size-6 rounded-full ring-1 ring-white/25"
                            style={{ background: qc.hex }}
                          />
                        </button>
                      ))}
                    </div>
                    <div className="confirm-choices mt-2" aria-label="表面质感" role="group">
                      {FINISH_CHIPS.map((fin) => (
                        <button
                          type="button"
                          key={fin}
                          aria-pressed={finish === fin}
                          onClick={() => handlePickFinish(fin)}
                        >
                          {FINISH_LABEL[fin]}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {codeField}
                {diameterMm !== 1.75 && validDiameter(diameterMm) && (
                  <p role="status" className="py-1 text-xs text-amber-300">
                    本卷可入库，关联拓竹打印机需要 1.75 mm 耗材。
                  </p>
                )}
                {catalogLoading && (
                  <p role="status" className="py-1 text-xs text-dim">
                    正在读取本机色卡…
                  </p>
                )}
              </section>
            </>
          )}

          <section className="flex items-center gap-2 py-4">
            <label htmlFor="diameter" className="shrink-0 text-xs font-semibold text-fg">
              线径
            </label>
            {[1.75, 2.85, 3].map((d) => (
              <button
                type="button"
                key={d}
                aria-pressed={d === diameterMm}
                onClick={() => {
                  setDiameter(String(d));
                  setFormError('');
                }}
                className={
                  'num h-11 shrink-0 rounded-lg px-2 text-sm font-medium ' +
                  (diameterMm === d ? 'bg-accent text-accent-ink' : 'bg-white/8 text-fg')
                }
              >
                {d.toFixed(2)}
              </button>
            ))}
            <label className="flex min-w-0 flex-1 items-center rounded-lg bg-stage px-2 ring-1 ring-white/10 focus-within:ring-accent">
              <input
                id="diameter"
                inputMode="decimal"
                value={diameterText}
                maxLength={6}
                onChange={(e) => {
                  setDiameter(e.target.value);
                  setFormError('');
                }}
                className="num h-11 min-w-0 flex-1 bg-transparent text-right outline-none"
              />
              <span className="ml-1 text-xs text-dim">mm</span>
            </label>
          </section>

          {/* 4. 净重、包装与卷数 */}
          <section className="py-4">
            <div className="mb-2 text-xs font-semibold text-[#d4d7dd]">净重、包装与卷数</div>

            {/* 净重预设 + 克数输入 */}
            <div className="flex items-center gap-1.5">
              <div className="no-bar flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
                {WEIGHT_PRESETS.map((w) => {
                  const active = netWeightG === w.grams;
                  return (
                    <button
                      key={w.grams}
                      type="button"
                      onClick={() => handlePickWeight(w.grams)}
                      aria-pressed={active}
                      className={`num h-11 shrink-0 rounded-lg px-2.5 text-xs font-semibold transition active:scale-95 ${
                        active
                          ? 'bg-[#14c65a] text-[#04210f]'
                          : 'bg-[#26282d] text-[#d4d7dd] ring-1 ring-white/6'
                      }`}
                    >
                      {w.label}
                    </button>
                  );
                })}
              </div>
              <div className="relative w-20 shrink-0">
                <input
                  value={weightInput}
                  onChange={(e) => handleWeightInputChange(e.target.value)}
                  inputMode="numeric"
                  aria-label="自定义净重克数"
                  aria-invalid={weightInvalid}
                  className={`num h-11 w-full rounded-lg bg-[#131417] pl-2.5 pr-6 text-right text-xs font-semibold text-white outline-none ring-1 ${
                    weightInvalid
                      ? 'ring-[#ff6b61] focus:ring-[#ff6b61]'
                      : 'ring-white/10 focus:ring-[#14c65a]'
                  }`}
                />
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-faint">
                  g
                </span>
              </div>
            </div>

            {/* 包装 + 卷数 */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="grid min-w-36 flex-1 grid-cols-2 rounded-lg bg-[#131417] p-1 ring-1 ring-white/8">
                {(
                  [
                    ['spool', '带料盘'],
                    ['refill', '补充装'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={format === val}
                    onClick={() => setFormat(val)}
                    className={`h-11 rounded-lg text-xs font-semibold transition ${
                      format === val ? 'bg-white/15 text-white' : 'text-faint'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="inline-flex h-10 items-center gap-1 rounded-lg bg-[#131417] px-1.5 ring-1 ring-white/8">
                <button
                  type="button"
                  aria-label="减少卷数"
                  disabled={count <= 1}
                  onClick={() => setCount((c) => Math.max(1, c - 1))}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg bg-[#26282d] text-[#f2f3f5] active:scale-90 disabled:opacity-35"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="num min-w-[2.2rem] text-center text-sm font-bold text-white">
                  {count} 卷
                </span>
                <button
                  type="button"
                  aria-label="增加卷数"
                  disabled={count >= 50}
                  onClick={() => setCount((c) => Math.min(50, c + 1))}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg bg-[#26282d] text-[#f2f3f5] active:scale-90 disabled:opacity-35"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* 底部固定单手按钮 + 始终可见的错误提示 */}
        <div className="shrink-0 border-t border-white/8 bg-[#131417] px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
          {formError && (
            <div
              role="alert"
              className="mb-2.5 rounded-lg bg-[#ff6b61]/14 px-3 py-2 text-xs text-[#ff9d96] ring-1 ring-[#ff6b61]/30"
            >
              {formError}
            </div>
          )}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={onSkip}
              className="h-12 w-24 shrink-0 rounded-lg bg-[#26282d] text-sm font-semibold text-[#d4d7dd] transition active:scale-[0.98] disabled:opacity-45"
            >
              {mode === 'edit' ? '取消' : manual ? '返回' : '跳过'}
            </button>
            <button
              type="button"
              disabled={!connected || submitting}
              onClick={() => void handleConfirm()}
              className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-lg bg-[#14c65a] text-sm font-bold text-[#04210f] transition active:scale-[0.98] disabled:opacity-60"
            >
              {!connected && !submitting ? (
                <span>等待重连</span>
              ) : submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{mode === 'edit' ? '正在保存…' : '正在入库…'}</span>
                </>
              ) : (
                <span>{mode === 'edit' ? '保存修改' : manual ? '确认入库' : '入库，扫下一个'}</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
