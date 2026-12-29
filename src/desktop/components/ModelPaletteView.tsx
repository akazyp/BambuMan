import React, { useEffect, useCallback, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  AlertTriangle,
  Box,
  ClipboardCopy,
  Copy,
  Download,
  ImagePlus,
  Plus,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  colorDistanceLab,
  colorDistanceHint,
  colorDistanceLabel,
  largeColorDifference,
  isValidHex,
  normalizeHex,
} from '@shared/colorUtils';
import { userGuide } from '@shared/guidance';
import type { Brand, FilamentSpec, SpoolItem, ThreeMfAnalysis } from '@shared/types';
import { extractDominantColors, rgbToHex } from '../imageColors';
import { formatColorLabel, formatWeight } from '../labels';
import { SpecPicker } from './SpecPicker';
import { lookOf } from '../look';
import { SpoolGlyph } from './SpoolGlyph';
import type { ThreeMfSlotAppearance } from './ThreeMfViewer';
import { Button, IconButton, Modal, Segmented, TopBar } from './ui';

import { ModelPreview } from './ModelPreview';
import {
  aggregateDemand,
  candidateFor,
  colorChanges,
  demandSummary,
  matchesMaterial,
  paletteInventory,
  type PaletteSlotItem,
  type MatchScope,
} from '@shared/palettePlan';

interface ModelPaletteViewProps {
  brands: Brand[];
  specs: FilamentSpec[];
  spools: SpoolItem[];
  onSelectSpec: (specId: string) => void;
  onToast: (text: string, kind?: 'success' | 'info' | 'warning') => void;
}

export const ModelPaletteView: React.FC<ModelPaletteViewProps> = ({
  brands,
  specs,
  spools,
  onSelectSpec,
  onToast,
}) => {
  const [scope, setScope] = useState<MatchScope>('owned');
  const [materialLock, setMaterialLock] = useState<string>('PLA');
  const [threeMf, setThreeMf] = useState<ThreeMfAnalysis | null>(null);
  const [previewImgUrl, setPreviewImgUrl] = useState<string | null>(null);
  const [slots, setSlots] = useState<PaletteSlotItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [pickingSlotId, setPickingSlotId] = useState<string | null>(null);
  const [manualHex, setManualHex] = useState('#C89B6E');
  const [exporting, setExporting] = useState(false);
  const [confirmExport, setConfirmExport] = useState(false);
  const [opening, setOpening] = useState(false);
  const busy = opening || exporting;
  const generation = useRef(0);
  const manualNo = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useEffect(
    () => () => {
      if (previewImgUrl) URL.revokeObjectURL(previewImgUrl);
    },
    [previewImgUrl],
  );

  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const brandMap = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const specMap = useMemo(() => new Map(specs.map((s) => [s.id, s])), [specs]);

  const demo = spools.length > 0 && spools.every((s) => s.sample);
  const inventoryBySpec = useMemo(() => paletteInventory(spools), [spools]);
  const demand = useMemo(() => aggregateDemand(slots, inventoryBySpec), [slots, inventoryBySpec]);
  const poolFor = useCallback(
    (range: MatchScope) =>
      specs.filter((p) =>
        range === 'owned' ? inventoryBySpec.has(p.id) : range === 'all' || p.brandId === 'bambu-lab',
      ),
    [inventoryBySpec, specs],
  );
  const scoped = useMemo(() => poolFor(scope), [poolFor, scope]);
  const candidateSpecs = useMemo(
    () => scoped.filter((p) => candidateFor(undefined, p, materialLock)),
    [scoped, materialLock],
  );

  const getBestMatches = useCallback((hex: string, pool: FilamentSpec[], limit = 3) => {
    return pool
      .map((spec) => {
        const dist = colorDistanceLab(hex, spec.colorHex);
        return { spec, dist };
      })
      .sort((a, b) => a.dist - b.dist)
      .slice(0, limit);
  }, []);

  const remapAllSlots = useCallback(
    (rawSlots: PaletteSlotItem[], nextScope: MatchScope, nextMaterial: string) => {
      const pool = poolFor(nextScope);
      return rawSlots.map((slot) => {
        const candidates = pool.filter((p) => candidateFor(slot, p, nextMaterial));
        const best = getBestMatches(slot.colorHex, candidates, 1)[0];
        return { ...slot, targetSpecId: best?.spec.id };
      });
    },
    [poolFor, getBestMatches],
  );

  const suggested = useMemo(
    () =>
      new Map(
        slots.map((slot) => [
          slot.id,
          getBestMatches(
            slot.colorHex,
            scoped.filter((p) => candidateFor(slot, p, materialLock)),
            7,
          ),
        ]),
      ),
    [slots, scoped, materialLock, getBestMatches],
  );

  const applyThreeMfAnalysis = useCallback(
    (analysis: ThreeMfAnalysis) => {
      setThreeMf(analysis);
      setPreviewImgUrl(null);
      setMaterialLock('same');
      const effScope =
        scope === 'owned' && !inventoryBySpec.size ? (brandMap.has('bambu-lab') ? 'bambu' : 'all') : scope;
      setScope(effScope);
      const items = analysis.slots.map(({ rawColors, source, ...slot }) => slot);
      setSlots(remapAllSlots(items, effScope, 'same'));
      onToast(
        analysis.wasQuantized
          ? `已读取 ${analysis.fileName}（${analysis.totalColorsFound} 色归并为 ${items.length} 色）`
          : `已读取 ${analysis.fileName}（${items.length} 色）`,
        'success',
      );
    },
    [scope, inventoryBySpec, remapAllSlots, onToast, brandMap],
  );

  const handleOpenThreeMf = async (file?: File) => {
    if (!window.bambuApi || busy) return;
    const current = ++generation.current;
    setOpening(true);
    try {
      const res = file
        ? await window.bambuApi.parseThreeMfDrop(file)
        : await window.bambuApi.openThreeMfDialog();
      if (current !== generation.current || res.cancelled) return;
      if (!res.ok || !res.analysis) {
        onToast(userGuide(res.error, '3mf'), 'warning');
        return;
      }
      applyThreeMfAnalysis(res.analysis);
    } catch (err) {
      onToast(userGuide(err, '3mf'), 'warning');
    } finally {
      if (generation.current === current) setOpening(false);
    }
  };

  const loadImageFile = (file: File) => {
    if (busy) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 32 * 1024 * 1024) {
      onToast('请选择 32 MB 以内的 PNG、JPG 或 WebP 图片', 'warning');
      return;
    }
    const current = ++generation.current;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (current !== generation.current) {
        URL.revokeObjectURL(url);
        return;
      }
      const mode = materialLock === 'same' ? 'PLA' : materialLock;
      setMaterialLock(mode);
      flushSync(() => {
        setThreeMf(null);
        setPreviewImgUrl(url);
      });
      const canvas = previewCanvasRef.current;
      if (canvas) {
        const scale = Math.min(1, 900 / img.width, 700 / img.height);
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
      const dominant = extractDominantColors(img, 5);
      const items: PaletteSlotItem[] = dominant.map((hex, idx) => ({
        id: `img-${Date.now()}-${idx}`,
        label: `提取部位 ${idx + 1}`,
        colorHex: hex,
      }));
      setSlots(remapAllSlots(items, scope, mode));
      onToast(`已提取 ${items.length} 个主色，可点图继续吸色`, 'success');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (current === generation.current) onToast('无法读取图片，请换 PNG 或 JPG 重试', 'warning');
    };
    img.src = url;
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * canvas.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * canvas.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    const hex = rgbToHex(pixel[0], pixel[1], pixel[2]);
    const best = getBestMatches(hex, candidateSpecs, 1)[0];
    const nextItem: PaletteSlotItem = {
      id: `pick-${Date.now()}`,
      label: `部位 ${slots.length + 1}`,
      colorHex: hex,
      targetSpecId: best?.spec.id,
    };
    setSlots((prev) => [...prev, nextItem]);
    onToast(`取色 ${hex} → ${best ? best.spec.colorName : '无匹配'}`, 'info');
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    if (file.name.toLowerCase().endsWith('.3mf')) {
      await handleOpenThreeMf(file);
    } else if (file.type.startsWith('image/')) {
      loadImageFile(file);
    } else {
      onToast('仅支持 .3mf 模型或 PNG / JPG 图片', 'warning');
    }
  };

  const handleAddManualColor = () => {
    if (!isValidHex(manualHex)) {
      onToast('请输入有效色值（如 #C89B6E）', 'warning');
      return;
    }
    const hex = normalizeHex(manualHex);
    const best = getBestMatches(hex, candidateSpecs, 1)[0];
    const sequence = ++manualNo.current;
    setSlots((prev) => [
      ...prev,
      {
        id: `manual-${sequence}`,
        label: `参考色 ${sequence}`,
        colorHex: hex,
        targetSpecId: best?.spec.id,
      },
    ]);
  };

  const handleCopyAiPrompt = async () => {
    const ownedPool = specs.filter(
      (s) =>
        (materialLock === 'same'
          ? slots.some((slot) => candidateFor(slot, s, 'same'))
          : candidateFor(undefined, s, materialLock)) && (inventoryBySpec.get(s.id)?.count ?? 0) > 0,
    );
    if (ownedPool.length === 0) {
      onToast('当前材质暂无现货，请先入库或切换材质', 'warning');
      return;
    }
    const matLabel =
      materialLock === 'same' ? '与各槽材质及线径匹配的' : materialLock === 'all' ? '任意材质' : materialLock;
    const lines = ownedPool.map((s) => {
      const code = s.colorCode ? ` [${s.colorCode}]` : '';
      return `- ${s.series} · ${formatColorLabel(s)}${code}：${s.colorHex}`;
    });
    const prompt = `请为 3D 多色模型设计配色，严格只从以下${demo ? '示例' : '我已有的'} ${matLabel} 耗材颜色中选取（建议不超过 4 种颜色，标明各槽材质和颜色，实物以打样为准）：\n${lines.join('\n')}`;
    try {
      await navigator.clipboard.writeText(prompt);
      onToast(`已复制 ${ownedPool.length} 款${demo ? '示例' : '现货'}的配色提示词`, 'success');
    } catch {
      onToast('复制失败，请稍后重试', 'warning');
    }
  };

  const handleCopyShoppingOrPickList = async () => {
    if (slots.length === 0) return;
    const lines = demand.map((d) => {
      const p = specMap.get(d.id);
      if (!p) return d.labels.join('、') + ' · 色卡已移除，请重选';
      const brand = brandMap.get(p.brandId);
      return [
        d.labels.join('、'),
        brand?.shortName || brand?.name,
        p.series,
        formatColorLabel(p),
        p.colorCode,
        p.colorHex,
        demandSummary(d),
        d.stock && d.stock.count + ' 卷，' + d.stock.locations.join(' / '),
      ]
        .filter(Boolean)
        .join(' · ');
    });
    for (const slot of slots.filter((s) => !s.targetSpecId))
      lines.push(slot.label + ' · ' + slot.colorHex + ' · 未选定耗材');
    if (threeMf) lines.push('项目用量按全部打印盘汇总，未知用量和换卷请在重新切片后核对。');
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onToast('已复制配料与取料清单', 'success');
    } catch {
      onToast('复制失败，请稍后重试', 'warning');
    }
  };

  const handleExportThreeMf = async () => {
    if (!threeMf || !window.bambuApi) return;
    const replacements = changes;
    if (!replacements.length) {
      onToast('请先为模型中的原始槽位选择目标颜色', 'warning');
      return;
    }
    setConfirmExport(false);
    setExporting(true);
    try {
      const res = await window.bambuApi.exportRemappedThreeMf(threeMf.sourceId, replacements);
      if (res.cancelled) return;
      if (res.ok) {
        onToast('副本颜色已核对，请在切片软件中核对预设并重新切片', 'success');
      } else {
        onToast(userGuide(res.error, 'export3mf'), 'warning');
      }
    } catch (err) {
      onToast(userGuide(err, 'export3mf'), 'warning');
    } finally {
      setExporting(false);
    }
  };

  const slotAppearances = useMemo<ThreeMfSlotAppearance[]>(
    () =>
      (threeMf?.slots ?? []).map((s) => {
        const targetId = slots.find((item) => item.id === s.id)?.targetSpecId;
        const target = targetId ? specMap.get(targetId) : undefined;
        return {
          slotIndex: s.index,
          label: s.label,
          originalHex: s.colorHex,
          remappedHex: target?.colorHex,
          finish: target?.finish,
        };
      }),
    [threeMf, slots, specMap],
  );

  const exportPlan = useMemo(() => {
    try {
      return { changes: threeMf ? colorChanges(threeMf, slots, specMap) : [] };
    } catch {
      return { changes: [], error: '槽位或线径已变化，请重新匹配后导出' };
    }
  }, [threeMf, slots, specMap]);
  const changes = exportPlan.changes;
  // Safety checks
  const warnings = useMemo(() => {
    const msgs: string[] = exportPlan.error ? [exportPlan.error] : [];
    const chosenSpecs = slots
      .map((s) => (s.targetSpecId ? specMap.get(s.targetSpecId) : undefined))
      .filter(Boolean) as FilamentSpec[];
    const materials = Array.from(new Set(chosenSpecs.map((s) => s.material)));
    if (materials.length > 1) {
      msgs.push(`混合材质（${materials.join(' + ')}），层间可能粘接不牢`);
    }
    const nonAms = chosenSpecs.filter(
      (s) => !s.amsCompatible && (!s.product || ['不建议', '优先外置供料'].includes(s.product.amsStatus)),
    );
    const checkAms = chosenSpecs.filter((s) => !s.amsCompatible && !nonAms.includes(s));
    if (checkAms.length) msgs.push('需核对 AMS 适配：' + checkAms.map((s) => s.colorName).join('、'));
    if (nonAms.length > 0) {
      msgs.push(`不建议进 AMS：${nonAms.map((s) => s.colorName).join('、')}`);
    }
    const unassigned = slots.filter((s) => !s.targetSpecId || !specMap.has(s.targetSpecId)).length;
    if (unassigned) msgs.push(unassigned + ' 项未匹配，导出时保留原色');
    if (
      slots.some(
        (s) =>
          s.material &&
          s.targetSpecId &&
          specMap.has(s.targetSpecId) &&
          !matchesMaterial(s, specMap.get(s.targetSpecId)!),
      )
    ) {
      msgs.push('存在跨材质试色。副本保留原材质，实际换料请在切片软件中重选预设。');
    }
    for (const d of demand) {
      if (!d.shortG && d.stock && !d.needsSwap) continue;
      msgs.push((specMap.get(d.id)?.colorName ?? '已移除的颜色') + ' · ' + demandSummary(d));
    }
    return Array.from(new Set(msgs));
  }, [slots, specMap, demand, exportPlan]);

  const pickingSlot = slots.find((s) => s.id === pickingSlotId);
  const pickerPool = useMemo(
    () => scoped.filter((p) => candidateFor(pickingSlot, p, materialLock)),
    [scoped, pickingSlot, materialLock],
  );
  const ownedCounts = useMemo(
    () => new Map(Array.from(inventoryBySpec, ([id, v]) => [id, v.count] as const)),
    [inventoryBySpec],
  );

  const setTarget = (slotId: string, specId: string) =>
    setSlots((prev) => prev.map((it) => (it.id === slotId ? { ...it, targetSpecId: specId } : it)));

  const clearAll = () => {
    generation.current++;
    setThreeMf(null);
    setMaterialLock('PLA');
    setPreviewImgUrl(null);
    setSlots([]);
  };

  const loaded = !!threeMf || slots.length > 0 || previewImgUrl !== null;

  return (
    <div
      className="relative flex h-full flex-col overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragging(false);
      }}
      onDrop={(e) => void handleDrop(e)}
    >
      <input
        ref={imgInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) loadImageFile(f);
        }}
      />

      <TopBar title="配色" meta={threeMf?.fileName}>
        <Button
          kind="ghost"
          onClick={() => void handleCopyAiPrompt()}
          title="把现货颜色整理成提示词，粘贴给 AI 让它只用这些颜色"
        >
          <ClipboardCopy className="h-4 w-4" />
          {demo ? '复制示例配色提示词' : '复制现货配色提示词'}
        </Button>
        {loaded && (
          <>
            <Button onClick={() => imgInputRef.current?.click()}>
              <ImagePlus className="h-4 w-4" />
              参考图
            </Button>
            <Button onClick={() => void handleOpenThreeMf()}>
              <Box className="h-4 w-4" />
              打开模型
            </Button>
          </>
        )}
      </TopBar>

      {busy && (
        <div
          role="status"
          className="absolute inset-0 z-40 flex items-center justify-center gap-4 bg-stage/80 text-sm"
        >
          <span>{exporting ? '正在写入并校验模型副本…' : '正在读取模型与配色…'}</span>
          <Button onClick={() => void window.bambuApi?.cancelThreeMf()}>取消处理</Button>
        </div>
      )}
      {isDragging && (
        <div className="a-fade pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-3xl border-2 border-dashed border-accent bg-stage/85 text-lg font-medium">
          松手识别颜色
        </div>
      )}

      {!loaded ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center pb-14">
          <EmptyArt />
          <h2 className="mt-7 text-2xl font-semibold">拖一个多色模型进来</h2>
          <div className="mt-5 flex gap-2.5">
            <Button kind="primary" onClick={() => void handleOpenThreeMf()}>
              <Box className="h-4 w-4" />
              打开 .3mf 模型
            </Button>
            <Button onClick={() => imgInputRef.current?.click()}>
              <ImagePlus className="h-4 w-4" />
              从图片取色
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* 左：模型或参考图舞台 */}
          <div className="relative min-w-0 flex-1 overflow-hidden border-t border-line">
            {previewImgUrl ? (
              <div className="flex h-full items-center justify-center p-8">
                <canvas
                  ref={previewCanvasRef}
                  onClick={handleCanvasClick}
                  title="点哪里就取哪里的颜色"
                  className="max-h-full max-w-full cursor-crosshair rounded-xl"
                />
              </div>
            ) : threeMf?.preview ? (
              <ModelPreview
                key={threeMf.sourceId}
                preview={threeMf.preview}
                slotAppearances={slotAppearances}
                fileName={threeMf.fileName}
              />
            ) : (
              <div className="flex h-full flex-wrap content-center items-center justify-center gap-5 p-10">
                {slots.map((s) => {
                  const t = s.targetSpecId ? specMap.get(s.targetSpecId) : undefined;
                  return (
                    <SpoolGlyph
                      key={s.id}
                      {...(t ? lookOf(t) : { hex: s.colorHex })}
                      size={128}
                      className="a-pop"
                    />
                  );
                })}
              </div>
            )}
          </div>

          {/* 右：颜色对应关系 */}
          <aside className="flex w-[400px] shrink-0 flex-col border-l border-t border-line bg-panel">
            <div className="shrink-0 space-y-2.5 border-b border-line p-4">
              <Segmented<MatchScope>
                label="匹配范围"
                value={scope}
                onChange={(v) => {
                  setScope(v);
                  setSlots((prev) => remapAllSlots(prev, v, materialLock));
                }}
                options={[
                  { value: 'owned', label: demo ? '示例' : '我有的' },
                  ...(brandMap.has('bambu-lab') ? [{ value: 'bambu' as const, label: '拓竹全系' }] : []),
                  { value: 'all', label: '全部' },
                ]}
              />
              <label className="flex items-center justify-between gap-3 text-[13px] text-dim">
                匹配材质
                <select
                  className="field max-w-60"
                  value={materialLock}
                  onChange={(e) => {
                    const mode = e.target.value;
                    setMaterialLock(mode);
                    setSlots((prev) => remapAllSlots(prev, scope, mode));
                  }}
                >
                  {threeMf && <option value="same">跟随各槽原材质和线径</option>}
                  <option value="all">不限材质 · 仅试色</option>
                  {Array.from(new Set(specs.map((s) => s.material)))
                    .sort()
                    .map((mat) => (
                      <option key={mat} value={mat}>
                        {mat}
                        {threeMf ? ' · 仅试色' : ''}
                      </option>
                    ))}
                </select>
              </label>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {slots.map((slot) => {
                const target = slot.targetSpecId ? specMap.get(slot.targetSpecId) : undefined;
                const inv = target ? inventoryBySpec.get(target.id) : undefined;
                const distance = target ? colorDistanceLab(slot.colorHex, target.colorHex) : null;
                const top = suggested.get(slot.id) ?? [];
                const total = demand.find((d) => d.id === target?.id);
                return (
                  <div key={slot.id} className="group border-b border-line px-2.5 py-4 first:pt-1">
                    <div className="flex items-center gap-3.5">
                      {/* 左半原色、右半耗材色，贴在一起看差别 */}
                      <button
                        type="button"
                        onClick={() => setPickingSlotId(slot.id)}
                        aria-label={`为 ${slot.label} 换一个颜色`}
                        title={
                          target
                            ? `左：模型原色 ${slot.colorHex}\n右：${target.colorName} ${target.colorHex}`
                            : '还没有匹配'
                        }
                        className="h-14 w-14 shrink-0 rounded-lg ring-1 ring-white/20 hover:ring-white/60"
                        style={{
                          background: `linear-gradient(90deg, ${slot.colorHex} 50%, ${target?.colorHex ?? 'var(--color-lift)'} 50%)`,
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <input
                          value={slot.label}
                          aria-label="部位名称"
                          onChange={(e) =>
                            setSlots((prev) =>
                              prev.map((it) => (it.id === slot.id ? { ...it, label: e.target.value } : it)),
                            )
                          }
                          className="w-full truncate bg-transparent text-xs text-dim outline-none focus:text-fg"
                        />
                        <button
                          type="button"
                          disabled={!target}
                          onClick={() => target && onSelectSpec(target.id)}
                          className="block max-w-full truncate text-left text-[15px] font-medium enabled:hover:underline"
                        >
                          {target ? target.colorName : '无匹配耗材'}
                        </button>
                        <div className="num mt-0.5 text-xs text-dim">
                          {slot.material && (
                            <span className="mr-1" title={slot.preset}>
                              {slot.material} →
                            </span>
                          )}
                          {target ? (
                            <span className="mr-2">{target.series}</span>
                          ) : (
                            <span>{slot.diameterMm ? slot.diameterMm + ' mm · ' : ''}请检查范围</span>
                          )}
                          {slot.usedG !== undefined && (
                            <span className="mr-2 whitespace-nowrap">需 {slot.usedG} g</span>
                          )}
                          {target &&
                            (inv ? (
                              <span className="whitespace-nowrap">余 {formatWeight(inv.remainingG)}</span>
                            ) : (
                              <span className="text-warn">缺货</span>
                            ))}
                        </div>
                      </div>
                      {distance !== null && (
                        <div className="shrink-0 text-right text-xs text-dim">
                          <span className={largeColorDifference(distance) ? 'text-warn' : ''}>
                            {largeColorDifference(distance) ? '请核对颜色' : '越小越接近'}
                          </span>
                          <div
                            title={colorDistanceHint}
                            className={
                              'num text-base font-medium ' +
                              (largeColorDifference(distance) ? 'text-warn' : 'text-fg')
                            }
                          >
                            {colorDistanceLabel(distance)}
                          </div>
                        </div>
                      )}
                    </div>
                    {total && total.labels.length > 1 && (
                      <p className={'mt-2 pl-[70px] text-xs ' + (total.shortG ? 'text-warn' : 'text-dim')}>
                        同款 {total.labels.length} 项合计 · {demandSummary(total)}
                      </p>
                    )}
                    {threeMf && slot.index === undefined && (
                      <p className="mt-1 pl-[70px] text-xs text-dim">仅供参考，不写入模型</p>
                    )}
                    <div className="mt-3 flex items-center gap-1.5 pl-[70px]">
                      {top.map(({ spec, dist }) => (
                        <button
                          key={spec.id}
                          type="button"
                          title={`${spec.series} ${spec.colorName}，${colorDistanceLabel(dist)}`}
                          aria-label={`改用 ${spec.colorName}`}
                          aria-pressed={spec.id === slot.targetSpecId}
                          onClick={() => setTarget(slot.id, spec.id)}
                          className={`h-6 w-6 rounded-full shadow-[inset_0_0_0_1px_rgb(255_255_255/0.2)] transition-colors hover:outline hover:outline-offset-1 ${
                            spec.id === slot.targetSpecId ? 'outline-2 outline-offset-2 outline-fg' : ''
                          }`}
                          style={{ backgroundColor: spec.colorHex }}
                        />
                      ))}
                      <span className="ml-auto flex">
                        {target && (
                          <IconButton
                            label={`复制色值 ${target.colorHex}`}
                            className="!h-7 !w-7"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(target.colorHex);
                                onToast(`已复制 ${target.colorHex}`, 'info');
                              } catch {
                                onToast('复制失败，请稍后重试', 'warning');
                              }
                            }}
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </IconButton>
                        )}
                        <IconButton
                          label="移除这个颜色"
                          className="!h-7 !w-7"
                          onClick={() => setSlots((prev) => prev.filter((it) => it.id !== slot.id))}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </IconButton>
                      </span>
                    </div>
                  </div>
                );
              })}

              <form
                className="mt-2 flex items-center gap-2 px-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAddManualColor();
                }}
              >
                <input
                  type="color"
                  aria-label="手动选择颜色"
                  value={isValidHex(manualHex) ? normalizeHex(manualHex) : '#C89B6E'}
                  onChange={(e) => setManualHex(e.target.value.toUpperCase())}
                  className="h-[34px] w-11 shrink-0"
                />
                <input
                  value={manualHex}
                  aria-label="颜色色值"
                  onChange={(e) => setManualHex(e.target.value)}
                  className="field font-mono uppercase"
                />
                <Button type="submit">
                  <Plus className="h-4 w-4" />
                  加颜色
                </Button>
              </form>
            </div>

            {warnings.length > 0 && (
              <div className="max-h-28 shrink-0 space-y-1.5 overflow-y-auto border-t border-line px-4 py-3 text-[13px] text-warn">
                {warnings.map((w) => (
                  <div key={w} className="flex gap-2 leading-relaxed">
                    <AlertTriangle className="mt-[3px] h-3.5 w-3.5 shrink-0" />
                    {w}
                  </div>
                ))}
              </div>
            )}
            <div className="flex shrink-0 items-center gap-1 border-t border-line p-3">
              <IconButton label="清空" onClick={clearAll}>
                <X className="h-4 w-4" />
              </IconButton>
              <IconButton
                label="全部重新匹配最接近的"
                onClick={() => setSlots((p) => remapAllSlots(p, scope, materialLock))}
              >
                <Wand2 className="h-4 w-4" />
              </IconButton>
              <Button
                kind={threeMf ? 'soft' : 'primary'}
                className="ml-auto"
                onClick={() => void handleCopyShoppingOrPickList()}
              >
                <ClipboardCopy className="h-4 w-4" />
                复制取料单
              </Button>
              {threeMf && (
                <Button
                  kind="primary"
                  className="ml-1"
                  disabled={busy || !changes.length}
                  onClick={() => setConfirmExport(true)}
                >
                  <Download className="h-4 w-4" />
                  {exporting ? '正在导出' : '导出 .3mf'}
                </Button>
              )}
            </div>
          </aside>
        </div>
      )}

      {threeMf && confirmExport && (
        <Modal
          title="核对配色副本"
          width={600}
          onClose={() => setConfirmExport(false)}
          footer={
            <>
              <Button onClick={() => setConfirmExport(false)}>返回调整</Button>
              <Button
                kind="primary"
                disabled={busy || !changes.length}
                onClick={() => void handleExportThreeMf()}
              >
                仅改颜色并另存
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-[13px]">
            <p className="leading-5">
              副本保留原材质、温度、打印预设和已有的切片数据。请在切片软件中核对料卷与预设，重新切片后再打印。
            </p>
            <div className="divide-y divide-line rounded-lg bg-stage px-3">
              {threeMf.slots.map((original) => {
                const id = slots.find((slot) => slot.id === original.id)?.targetSpecId;
                const target = id ? specMap.get(id) : undefined;
                const different = target && !matchesMaterial(original, target);
                return (
                  <div key={original.id} className="space-y-1.5 py-3">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {original.label} · {original.material || '材质未指定'}{' '}
                        {original.diameterMm && original.diameterMm + ' mm'}
                      </span>
                      <span
                        className="size-4 rounded-full border border-line"
                        style={{ backgroundColor: original.colorHex }}
                      />
                      <span className="num">{original.colorHex}</span>
                      {target ? (
                        <>
                          →
                          <span
                            className="size-4 rounded-full border border-line"
                            style={{ backgroundColor: target.colorHex }}
                          />
                          <span className="num">{target.colorHex}</span>
                        </>
                      ) : (
                        <span className="text-dim">保留原色</span>
                      )}
                    </div>
                    {target && largeColorDifference(colorDistanceLab(original.colorHex, target.colorHex)) && (
                      <p className="text-xs text-warn">色差较大，请核对目标颜色。</p>
                    )}
                    {original.preset && (
                      <p className="truncate text-xs text-dim" title={original.preset}>
                        原预设 · {original.preset}
                      </p>
                    )}
                    {target && (
                      <p className={different ? 'text-warn' : 'text-dim'}>
                        参考耗材 · {target.series} {target.colorName}
                        {different && ' · 材质不同，请重选切片预设'}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            {slots.some((s) => s.index === undefined) && (
              <p className="text-dim">手动添加的参考色不会写入模型。</p>
            )}
            {demand.map((d) => (
              <p
                key={d.id}
                className={d.shortG || d.unknown || d.needsSwap || !d.stock ? 'text-warn' : 'text-dim'}
              >
                {specMap.get(d.id)?.colorName} · {demandSummary(d)}
              </p>
            ))}
          </div>
        </Modal>
      )}
      {pickingSlot && (
        <Modal
          title={
            <span className="flex items-center gap-2.5">
              <span
                className="h-5 w-5 rounded-full shadow-[0_0_0_1px_rgb(255_255_255/0.2)]"
                style={{ backgroundColor: pickingSlot.colorHex }}
              />
              {pickingSlot.label} 用哪个颜色？
            </span>
          }
          onClose={() => setPickingSlotId(null)}
          width={560}
        >
          <SpecPicker
            specs={pickerPool}
            brands={brands}
            selectedId={pickingSlot.targetSpecId}
            similarTo={pickingSlot.colorHex}
            initialMaterial="all"
            owned={ownedCounts}
            height={300}
            onSelect={(s) => {
              setTarget(pickingSlot.id, s.id);
              setPickingSlotId(null);
            }}
          />
        </Modal>
      )}
    </div>
  );
};

/** 空状态插图：彩色方块模型，逐层打印出来 */
const EmptyArt: React.FC = () => {
  const cube = (x: number, y: number, c: string, i: number) => (
    <g key={i} className="a-rise" style={{ animationDelay: `${i * 80}ms` }}>
      <g transform={`translate(${x} ${y})`}>
        <path d="M0-26 45 0 0 26-45 0Z" fill={c} />
        <path d="M-45 0 0 26V78L-45 52Z" fill={c} />
        <path d="M-45 0 0 26V78L-45 52Z" fill="#000" fillOpacity="0.22" />
        <path d="M45 0 0 26V78L45 52Z" fill={c} />
        <path d="M45 0 0 26V78L45 52Z" fill="#000" fillOpacity="0.42" />
      </g>
    </g>
  );
  return (
    <svg viewBox="0 0 240 236" className="h-52" aria-hidden>
      {[
        [120, 104, '#0A56C2'],
        [75, 130, '#F4EE2A'],
        [165, 130, '#C12E1F'],
        [120, 156, '#F2F3F5'],
        [120, 52, '#14C65A'],
      ].map(([x, y, c], i) => cube(x as number, y as number, c as string, i))}
    </svg>
  );
};
