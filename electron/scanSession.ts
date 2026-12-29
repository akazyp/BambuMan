import { unchangedSpool } from './spoolUndo';
import { HttpError, ScanLedger, type StockRequest } from './scanLedger';
import { diameterOf } from '../src/shared/diameter';
import { codeKey, resolveColor } from '../src/shared/colorCodes';
import crypto from 'node:crypto';
import { sameColorName } from '../src/shared/colorAliases';
import { userGuide } from '../src/shared/guidance';
import type {
  DatabaseSchema,
  DesktopEvent,
  FilamentSpec,
  LabelConfirmInput,
  LabelDraft,
  OcrResultPayload,
  ScanMode,
  SpoolFormat,
  SpoolItem,
} from '../src/shared/types';
import type { InventoryDB } from './db';
import {
  hasLabelConflict,
  removedLabelBrand,
  matchRememberedLabel,
  mergeLabels,
  parseThirdPartyLabel,
  wordSimilarity,
  type ParsedLabel,
} from './labelParser';
import { logError } from './log';
import { runMacVisionOcr } from './ocr';
import { analyzeBambuLabel, detectFormat } from './ocrParser';

const MAX_SCANS = 50;
const LIVE_MERGE_WINDOW_MS = 4000;
const LIVE_MERGE_MAX_FRAMES = 3;
const MAX_LIVE_BUFFERS = 50;
export const AUTH_ERROR = '连接已失效，请重新扫一次电脑上的二维码';

interface StockedSnapshot {
  specId: string;
  format: SpoolFormat;
  netWeightG: number;
  matchReason?: OcrResultPayload['matchReason'];
  spoolIds: string[];
}

interface ScanRecord {
  epoch?: string;
  kind: 'bambu' | 'third_party' | 'manual_scan';
  source: 'mobile' | 'desktop';
  rawText: string;
  specId?: string;
  parsed?: ParsedLabel;
  autoAdded?: boolean;
  confirmed: boolean;
  stocked?: StockedSnapshot;
}

interface LiveBufferEntry {
  mode: ScanMode;
  parsed: ParsedLabel;
  frames: number;
  startedAt: number;
  updatedAt: number;
}

/** Owns scan identity, pending confirmations, accumulated OCR frames and undo rights.
 * A reset invalidates mobile operations without aborting a separate desktop photo import.
 */
export class ScanSession {
  readonly ledger: ScanLedger;
  constructor(
    private readonly db: InventoryDB,
    private readonly onEvent: (event: DesktopEvent) => void,
    private readonly mobileToken: () => string,
    private readonly ocrBinaryPath: string,
    private readonly underRosetta: boolean,
    private readonly vision = { read: runMacVisionOcr, now: () => performance.now() },
  ) {
    this.ledger = new ScanLedger(db);
  }
  clearFrames() {
    this.liveBuffers.clear();
  }
  resetMobile() {
    this.clearFrames();
    for (const [id, entry] of this.scans) if (entry.source === 'mobile') this.scans.delete(id);
    this.sessionSpoolIds.clear();
  }
  hasRoll(id: string) {
    return this.sessionSpoolIds.has(id);
  }
  forgetRoll(id: string) {
    this.sessionSpoolIds.delete(id);
  }
  getScan(id: string) {
    return this.scans.get(id);
  }
  private scans = new Map<string, ScanRecord>();
  private sessionSpoolIds = new Map<string, SpoolItem>();

  rememberRoll(id: string) {
    const sp = this.db.getSpool(id);
    if (!sp) return;
    this.sessionSpoolIds.set(id, structuredClone(sp));
    if (this.sessionSpoolIds.size > MAX_SCANS * 50)
      this.sessionSpoolIds.delete(this.sessionSpoolIds.keys().next().value!);
  }

  private liveBuffers = new Map<string, LiveBufferEntry>();
  guardScannedRolls(ids: string[]): void {
    if (
      ids.some(
        (id) =>
          !this.sessionSpoolIds.has(id) ||
          !unchangedSpool(this.sessionSpoolIds.get(id), this.db.getSpool(id)),
      )
    ) {
      throw new HttpError(409, '这卷料已有后续改动，不能撤销或替换。请到电脑端核对');
    }
    const current = this.db.getState();
    if (
      current.spools.some(
        (s) => ids.includes(s.id) && (s.status === 'in_ams' || s.remainingG !== s.initialWeightG),
      ) ||
      current.printDeductions?.some((rec) => rec.items.some((item) => ids.includes(item.spoolId)))
    ) {
      throw new HttpError(409, '已在机或用过的耗材无法撤销入库，请到电脑端核对');
    }
  }

  makeScanId(): string {
    return `scan-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  }

  rememberScan(scanId: string, record: ScanRecord): void {
    this.scans.set(scanId, { ...record, epoch: this.db.scanEpoch });
    while (this.scans.size > MAX_SCANS) {
      const oldestKey = this.scans.keys().next().value;
      if (!oldestKey) break;
      this.scans.delete(oldestKey);
    }
  }

  private rememberFrame(key: string, entry: LiveBufferEntry): void {
    this.liveBuffers.delete(key);
    this.liveBuffers.set(key, entry);
    while (this.liveBuffers.size > MAX_LIVE_BUFFERS) {
      const oldestKey = this.liveBuffers.keys().next().value;
      if (!oldestKey) break;
      this.liveBuffers.delete(oldestKey);
    }
  }

  private isSameBambuSkipped(specId: string, skipScanId?: string, skipSpecId?: string): boolean {
    if (skipSpecId && skipSpecId === specId) return true;
    if (!skipScanId) return false;
    const prev = this.scans.get(skipScanId);
    if (!prev) return false;
    const prevSpecId = prev.stocked?.specId ?? prev.specId;
    return Boolean(prevSpecId && prevSpecId === specId);
  }

  private isSameThirdPartySkipped(parsed: ParsedLabel, skipScanId?: string, skipSpecId?: string): boolean {
    const currentSpecId = parsed.remembered?.specId ?? parsed.draft.specId;
    if (skipSpecId && currentSpecId && skipSpecId === currentSpecId) {
      return true;
    }
    if (!skipScanId) return false;
    const prev = this.scans.get(skipScanId);
    if (!prev) return false;

    const prevSpecId =
      prev.stocked?.specId ?? prev.specId ?? prev.parsed?.remembered?.specId ?? prev.parsed?.draft.specId;
    if (prevSpecId && currentSpecId && prevSpecId === currentSpecId) {
      return true;
    }

    if (prev.parsed) {
      if (
        parsed.raw.diameterMm &&
        prev.parsed.raw.diameterMm &&
        parsed.raw.diameterMm !== prev.parsed.raw.diameterMm
      )
        return false;
      if (
        parsed.raw.colorCode &&
        prev.parsed.raw.colorCode &&
        codeKey(parsed.raw.colorCode) !== codeKey(prev.parsed.raw.colorCode)
      )
        return false;
      if (
        parsed.draft.brandId &&
        prev.parsed.draft.brandId &&
        parsed.draft.brandId !== prev.parsed.draft.brandId
      )
        return false;
      const hasRaw = Boolean(parsed.raw.brand || parsed.raw.series || parsed.raw.color);
      if (
        hasRaw &&
        prev.parsed.raw.brand === parsed.raw.brand &&
        prev.parsed.raw.series === parsed.raw.series &&
        prev.parsed.raw.color === parsed.raw.color
      ) {
        return true;
      }
      if (wordSimilarity(prev.parsed.words, parsed.words) >= 0.6) {
        return true;
      }
    }

    return false;
  }

  private enrichMergedParsed(merged: ParsedLabel, state: DatabaseSchema): ParsedLabel {
    if (merged.remembered) return merged;
    const specById = new Map(state.specs.map((s) => [s.id, s]));
    const canReuseMemory =
      Boolean(
        merged.raw.brand &&
        merged.raw.color &&
        merged.draft.material &&
        merged.draft.brandId &&
        merged.draft.colorName,
      ) && !merged.draft.missing.some((k) => k === 'brand' || k === 'series' || k === 'color');
    if (canReuseMemory) {
      const learned = (state.labelMemory ?? []).flatMap((m) => {
        const spec = specById.get(m.specId);
        return spec ? [{ m, spec }] : [];
      });
      const hits = matchRememberedLabel({
        raw: merged.raw,
        words: merged.words,
        learned,
        inferredSpecId: merged.inferredSpecId,
      }).filter((x) => x.spec.brandId === merged.draft.brandId);
      const hitSpecIds = new Set(hits.map((x) => x.m.specId));
      const mem = hitSpecIds.size === 1 ? hits[0]?.m : undefined;
      if (mem) {
        const spec = specById.get(mem.specId)!;
        return {
          ...merged,
          remembered: mem,
          draft: {
            ...merged.draft,
            diameterMm: diameterOf(spec),
            brandId: spec.brandId,
            material: spec.material,
            series: spec.series,
            colorName: spec.colorName,
            colorNameEn: spec.colorNameEn ?? merged.draft.colorNameEn,
            colorHex: spec.colorHex,
            finish: spec.finish ?? merged.draft.finish,
            netWeightG: merged.draft.netWeightG || mem.netWeightG,
            format: merged.draft.format ?? mem.format,
            specId: spec.id,
            missing: [],
            learned: true,
          },
        };
      }
    }

    if (!merged.draft.specId && merged.draft.brandId && merged.draft.colorName) {
      const exact = resolveColor(
        state.specs.filter(
          (s) =>
            s.brandId === merged.draft.brandId &&
            (!merged.raw.diameterMm || diameterOf(s) === merged.raw.diameterMm) &&
            s.material === merged.draft.material &&
            s.series.trim().toLowerCase() === merged.draft.series.trim().toLowerCase() &&
            sameColorName(s.colorName, merged.draft.colorName),
        ),
        merged.raw.colorCode,
      ).item;
      if (exact) {
        return {
          ...merged,
          draft: {
            ...merged.draft,
            specId: exact.id,
            diameterMm: diameterOf(exact),
            colorCode: merged.raw.colorCode || exact.colorCode,
            colorHex: exact.colorHex,
            finish: exact.finish ?? merged.draft.finish,
            tempNozzle: merged.draft.tempNozzle ?? exact.tempNozzle,
            tempBed: merged.draft.tempBed ?? exact.tempBed,
          },
        };
      }
    }

    return merged;
  }

  private buildCooldownPayload(parsed: ParsedLabel, rawText: string, lineTexts: string[]): OcrResultPayload {
    const specId = parsed.remembered?.specId ?? parsed.draft.specId;
    const spec = specId ? this.db.getSpecById(specId) : undefined;
    const brand = spec ? this.db.getBrandById(spec.brandId) : undefined;
    const brandName = brand?.shortName ?? brand?.name ?? parsed.draft.detectedBrandName;
    const summary = spec ? this.db.getSpecInventorySummary(spec.id) : undefined;
    return {
      status: 'cooldown_same',
      ...(spec ? { spec } : {}),
      ...(brandName ? { brandName } : {}),
      ...(parsed.remembered ? { matchReason: 'memory' as const } : {}),
      ...(summary ? { totalCount: summary.activeCount, locations: summary.locations } : {}),
      draft: parsed.draft,
      rawText,
      lines: lineTexts,
    };
  }

  async processOcrImageFile(
    imagePath: string,
    options: {
      mode?: ScanMode;
      spoolFormat?: 'auto' | SpoolFormat;
      source?: 'mobile' | 'desktop';
      live?: boolean;
      skipSpecId?: string;
      skipScanId?: string;
      clientId?: string;
      shouldAbort?: () => boolean;
      ticket?: StockRequest;
    } = {},
  ): Promise<OcrResultPayload> {
    if (options.shouldAbort?.()) {
      return { status: 'no_match', rawText: '', lines: [] };
    }
    const epoch = this.db.scanEpoch;
    const session = options.source === 'desktop' ? undefined : this.mobileToken();
    const effectiveMode = options.mode ?? this.db.scanMode;
    this.ledger.check(epoch, effectiveMode);
    const source = options.source ?? 'mobile';
    const bufferKey = source + ':' + (options.clientId?.trim() || '');
    const receivedAt = this.vision.now();
    const previous = options.live ? this.liveBuffers.get(bufferKey) : undefined;
    const ocr = await this.vision.read(imagePath, this.ocrBinaryPath, this.underRosetta);
    // 异步识别返回后，若手机端已取消（AbortController）或连接已断开，放弃后续入库与状态写入
    if (options.shouldAbort?.()) {
      return { status: 'no_match', rawText: '', lines: [] };
    }
    if (session !== undefined && session !== this.mobileToken()) throw new HttpError(401, AUTH_ERROR);
    this.ledger.check(epoch, effectiveMode);
    if (options.ticket) {
      const completed = this.ledger.replay(options.ticket);
      if (completed) return completed;
    }
    const lineTexts = ocr.lines.map((l) => l.text);
    const rawText = ocr.fullText.trim();

    if (!rawText) {
      this.liveBuffers.delete(bufferKey);
      return {
        status: 'no_text',
        message: '没看清标签上的字，请靠近一点、避免反光再试',
        rawText: '',
        lines: [],
      };
    }

    const currentState = this.db.getState();
    const removed = removedLabelBrand(rawText, currentState.brands, currentState.removedBuiltinBrands ?? []);
    if (removed) {
      this.liveBuffers.delete(bufferKey);
      return {
        status: 'no_match',
        message: `「${removed.shortName}」已删除，可在电脑的品牌管理中恢复`,
        rawText,
        lines: lineTexts,
      };
    }
    const detectedFormat = detectFormat(rawText);

    // 1. Official Bambu Lab label
    const bambuAnalysis = analyzeBambuLabel(rawText, currentState.brands, currentState.specs, ocr.lines);
    if (bambuAnalysis.kind === 'match') {
      const bambu = bambuAnalysis.match;
      this.liveBuffers.delete(bufferKey);
      const spec = bambu.spec;
      const brand = this.db.getBrandById(spec.brandId);
      const brandName = brand?.shortName ?? brand?.name ?? '拓竹';
      const matchReason = bambu.reason;

      if (effectiveMode === 'add') {
        if (this.isSameBambuSkipped(spec.id, options.skipScanId, options.skipSpecId)) {
          const summary = this.db.getSpecInventorySummary(spec.id);
          return {
            status: 'cooldown_same',
            spec,
            brandName,
            matchReason,
            totalCount: summary.activeCount,
            locations: summary.locations,
            rawText,
            lines: lineTexts,
          };
        }

        const format: SpoolFormat =
          options.spoolFormat && options.spoolFormat !== 'auto'
            ? options.spoolFormat
            : (detectedFormat ?? currentState.settings.defaultScanFormat);
        const netWeightG = bambu.netWeightG ?? spec.netWeightG;
        const scanId = this.makeScanId();
        const { spools } = this.ledger.commit(options.ticket, scanId, source, matchReason, () => ({
          spec,
          spools: this.db.stockRolls(spec, format, netWeightG, 1),
        }));
        const spoolIds = spools.map((s) => s.id);
        if (source === 'mobile') {
          for (const id of spoolIds) this.rememberRoll(id);
        }
        const responseSpec: FilamentSpec = netWeightG !== spec.netWeightG ? { ...spec, netWeightG } : spec;

        this.rememberScan(scanId, {
          kind: 'bambu',
          source,
          rawText,
          specId: spec.id,
          confirmed: true,
          stocked: {
            specId: spec.id,
            format,
            netWeightG,
            matchReason,
            spoolIds,
          },
        });

        const summary = this.db.getSpecInventorySummary(spec.id);
        const nextState = this.db.getState();

        this.onEvent({
          type: 'ocr_added',
          spec: responseSpec,
          spool: structuredClone(spools[0]),
          format,
          rawText,
          count: spools.length,
          state: nextState,
        });

        return {
          status: 'added',
          scanId,
          spoolIds,
          spec: responseSpec,
          brandName,
          format,
          matchReason,
          totalCount: summary.activeCount,
          unopenedCount: summary.unopenedCount,
          openedCount: summary.openedCount + summary.inAmsCount,
          totalRemainingG: summary.totalRemainingG,
          locations: summary.locations,
          rawText,
          lines: lineTexts,
        };
      }

      const scanId = this.makeScanId();
      this.rememberScan(scanId, {
        kind: 'bambu',
        source,
        rawText,
        specId: spec.id,
        confirmed: false,
      });

      this.db.addScanLog({
        barcode: spec.colorCode ? `OCR:${spec.colorCode}` : 'OCR:TAG',
        specId: spec.id,
        action: 'lookup',
        source,
      });
      const summary = this.db.getSpecInventorySummary(spec.id);
      const nextState = this.db.getState();

      this.onEvent({
        type: 'ocr_lookup',
        spec,
        rawText,
        state: nextState,
      });

      return {
        status: 'lookup',
        scanId,
        spec,
        brandName,
        matchReason,
        totalCount: summary.activeCount,
        unopenedCount: summary.unopenedCount,
        openedCount: summary.openedCount + summary.inAmsCount,
        totalRemainingG: summary.totalRemainingG,
        locations: summary.locations,
        rawText,
        lines: lineTexts,
      };
    }

    if (bambuAnalysis.kind === 'incomplete_table') {
      this.liveBuffers.delete(bufferKey);
      return {
        status: 'no_match',
        message: bambuAnalysis.message,
        rawText,
        lines: lineTexts,
      };
    }

    // 2. Third-party label parsing
    let parsed = parseThirdPartyLabel(
      ocr.lines,
      currentState.brands,
      currentState.specs,
      currentState.labelMemory ?? [],
      detectedFormat,
    );

    if (parsed.diameterConflict) {
      this.liveBuffers.delete(bufferKey);
      return { status: 'no_match', message: '拍到多种线径，请单独扫描' };
    }
    if (parsed.codeConflict) {
      this.liveBuffers.delete(bufferKey);
      return { status: 'no_match', message: '拍到多个色号，请只对准一张标签' };
    }
    const now = this.vision.now();
    // 手机收到上一帧回执后才取下一帧。以回执到下一帧请求的间隔计连续尝试，
    // 避免慢速 Vision 永远卡在“识别中”。切模式、换标签或会话重置都要重新计数。
    const continuous =
      previous &&
      previous === this.liveBuffers.get(bufferKey) &&
      previous.mode === effectiveMode &&
      receivedAt >= previous.updatedAt &&
      receivedAt - previous.updatedAt <= LIVE_MERGE_WINDOW_MS &&
      !hasLabelConflict(previous.parsed, parsed)
        ? previous
        : undefined;
    // 超过四秒的内容不参与补全和记忆匹配。第三次仍不完整时只显示本轮有效字段。
    const freshBuffer =
      continuous && now - continuous.startedAt <= LIVE_MERGE_WINDOW_MS ? continuous : undefined;

    // 3. In live camera mode, suppress random desk/background text that doesn't look like a filament label
    if (options.live) {
      const hasKnownBrand = !parsed.draft.missing.includes('brand');
      const hasExplicitMaterial = /\b(PLA|PETG|ABS|ASA|TPU|PAHT|PA6|PA12|PPA|PPS|PVA|PVB|COPE|PC)\b/i.test(
        rawText,
      );
      const hasColorOrWeight =
        Boolean(parsed.draft.colorName || parsed.draft.colorNameEn) ||
        /\d+(?:\.\d+)?\s*(?:kg|公斤|千克)\b|\b\d{3,4}\s*(?:g|克)\b/i.test(rawText);
      const fillsActiveBuffer = Boolean(
        freshBuffer &&
        freshBuffer.parsed.draft.missing.some((field) => !parsed.draft.missing.includes(field)),
      );
      const isPlausibleFilamentLabel =
        Boolean(parsed.remembered) ||
        Boolean(parsed.raw.colorCode && (hasExplicitMaterial || parsed.draft.specId)) ||
        hasKnownBrand ||
        (parsed.matchedLayout && hasColorOrWeight) ||
        (hasExplicitMaterial && hasColorOrWeight) ||
        fillsActiveBuffer;

      if (!isPlausibleFilamentLabel) {
        this.liveBuffers.delete(bufferKey);
        return {
          status: 'no_match',
          rawText,
          lines: lineTexts,
        };
      }
    }

    // 4. Cooldown check before live buffering / auto-adding / returning draft
    if (
      effectiveMode === 'add' &&
      this.isSameThirdPartySkipped(parsed, options.skipScanId, options.skipSpecId)
    ) {
      this.liveBuffers.delete(bufferKey);
      return this.buildCooldownPayload(parsed, rawText, lineTexts);
    }

    // 5. At most three consecutive attempts. Only fresh fields can cross frames.
    if (options.live) {
      const frames = (continuous?.frames ?? 0) + 1;
      let startedAt = receivedAt;
      if (freshBuffer) {
        parsed = this.enrichMergedParsed(mergeLabels(freshBuffer.parsed, parsed), currentState);
        startedAt = freshBuffer.startedAt;
        if (
          effectiveMode === 'add' &&
          this.isSameThirdPartySkipped(parsed, options.skipScanId, options.skipSpecId)
        ) {
          this.liveBuffers.delete(bufferKey);
          return this.buildCooldownPayload(parsed, rawText, lineTexts);
        }
      }

      if (parsed.draft.missing.length > 0 && !parsed.remembered) {
        if (frames < LIVE_MERGE_MAX_FRAMES) {
          this.rememberFrame(bufferKey, {
            mode: effectiveMode,
            parsed,
            frames,
            startedAt,
            updatedAt: now,
          });
          return {
            status: 'reading',
            draft: parsed.draft,
            rawText,
            lines: lineTexts,
            message: '正在补全标签信息，请保持对准...',
          };
        }
        this.liveBuffers.delete(bufferKey);
      } else {
        this.liveBuffers.delete(bufferKey);
      }
    }

    // 6. Lookup mode for third-party labels
    if (effectiveMode === 'lookup') {
      const matchedSpecId = parsed.remembered?.specId ?? parsed.draft.specId;
      const spec = matchedSpecId ? this.db.getSpecById(matchedSpecId) : undefined;
      if (spec) {
        const brand = this.db.getBrandById(spec.brandId);
        const brandName = brand?.shortName ?? brand?.name ?? parsed.draft.detectedBrandName ?? '自定义';
        const scanId = this.makeScanId();
        this.rememberScan(scanId, {
          kind: 'third_party',
          source,
          rawText,
          specId: spec.id,
          parsed,
          confirmed: false,
        });
        this.db.addScanLog({
          barcode: spec.colorCode ? `OCR:${spec.colorCode}` : 'OCR:TAG',
          specId: spec.id,
          action: 'lookup',
          source,
        });
        const summary = this.db.getSpecInventorySummary(spec.id);
        const nextState = this.db.getState();

        this.onEvent({
          type: 'ocr_lookup',
          spec,
          rawText,
          state: nextState,
        });

        return {
          status: 'lookup',
          scanId,
          spec,
          brandName,
          matchReason: parsed.remembered ? 'memory' : 'series_color',
          totalCount: summary.activeCount,
          unopenedCount: summary.unopenedCount,
          openedCount: summary.openedCount + summary.inAmsCount,
          totalRemainingG: summary.totalRemainingG,
          locations: summary.locations,
          draft: parsed.draft,
          rawText,
          lines: lineTexts,
        };
      }

      return {
        status: 'not_found',
        draft: parsed.draft,
        rawText,
        lines: lineTexts,
        message: '库存和目录里还没找到这款耗材',
      };
    }

    // 7. Remembered label auto-add when autoAddKnownLabels !== false
    const rememberedSpec = parsed.remembered ? this.db.getSpecById(parsed.remembered.specId) : undefined;
    if (parsed.remembered && rememberedSpec && currentState.settings.autoAddKnownLabels !== false) {
      const format: SpoolFormat =
        options.spoolFormat && options.spoolFormat !== 'auto'
          ? options.spoolFormat
          : (parsed.draft.format ??
            detectedFormat ??
            parsed.remembered.format ??
            currentState.settings.defaultScanFormat);
      const netWeightG = parsed.draft.netWeightG || parsed.remembered.netWeightG || rememberedSpec.netWeightG;
      const scanId = this.makeScanId();
      const memoryId = parsed.remembered.id;
      const { spools } = this.ledger.commit(options.ticket, scanId, source, 'memory', () => {
        const spools = this.db.stockRolls(rememberedSpec, format, netWeightG, 1);
        this.db.touchLabelMemory(memoryId);
        return { spec: rememberedSpec, spools };
      });

      const spoolIds = spools.map((s) => s.id);
      if (source === 'mobile') {
        for (const id of spoolIds) this.rememberRoll(id);
      }

      const draftWithFormat: LabelDraft = { ...parsed.draft, format, netWeightG };
      this.rememberScan(scanId, {
        kind: 'third_party',
        source,
        rawText,
        specId: rememberedSpec.id,
        parsed: { ...parsed, draft: draftWithFormat },
        autoAdded: true,
        confirmed: false,
        stocked: {
          specId: rememberedSpec.id,
          format,
          netWeightG,
          matchReason: 'memory',
          spoolIds,
        },
      });

      const brand = this.db.getBrandById(rememberedSpec.brandId);
      const brandName = brand?.shortName ?? brand?.name ?? '自定义';
      const summary = this.db.getSpecInventorySummary(rememberedSpec.id);
      const nextState = this.db.getState();

      this.onEvent({
        type: 'ocr_added',
        spec: rememberedSpec,
        spool: spools[0],
        format,
        rawText,
        count: spools.length,
        state: nextState,
      });

      return {
        status: 'added',
        scanId,
        spoolIds,
        spec: rememberedSpec,
        brandName,
        format,
        matchReason: 'memory',
        totalCount: summary.activeCount,
        unopenedCount: summary.unopenedCount,
        openedCount: summary.openedCount + summary.inAmsCount,
        totalRemainingG: summary.totalRemainingG,
        locations: summary.locations,
        draft: draftWithFormat,
        rawText,
        lines: lineTexts,
      };
    }

    // 8. Unconfirmed third-party label -> draft (desktop emits modal event; mobile handles locally)
    const effectiveFormat: SpoolFormat | undefined =
      options.spoolFormat && options.spoolFormat !== 'auto'
        ? options.spoolFormat
        : (parsed.draft.format ?? detectedFormat);
    const draftWithFormat: LabelDraft = {
      ...parsed.draft,
      ...(effectiveFormat ? { format: effectiveFormat } : {}),
    };
    const scanId = this.makeScanId();
    this.rememberScan(scanId, {
      kind: 'third_party',
      source,
      rawText,
      specId: parsed.draft.specId,
      parsed: { ...parsed, draft: draftWithFormat },
      autoAdded: false,
      confirmed: false,
    });

    if (source === 'desktop') {
      const nextState = this.db.getState();
      this.onEvent({
        type: 'ocr_third_party',
        scanId,
        draft: draftWithFormat,
        rawText,
        lines: lineTexts,
        state: nextState,
      });
    }

    return {
      status: 'third_party_draft',
      scanId,
      draft: draftWithFormat,
      format: effectiveFormat,
      rawText,
      lines: lineTexts,
    };
  }

  /** 手工选款只按用户选定的规格操作。手填不学习标签，也不允许替换旧卷。 */
  manualEntry(body: Record<string, unknown>, ticket?: StockRequest): OcrResultPayload {
    const input = body.input as LabelConfirmInput | undefined;
    const id = typeof body.specId === 'string' ? body.specId : '';
    if (body.mode === 'lookup') {
      const spec = this.db.getSpecById(id);
      if (!spec) throw new HttpError(404, '目录有变化，请重新选款');
      const info = this.db.getSpecInventorySummary(id);
      return {
        status: 'lookup',
        spec,
        brandName: this.db.getBrandById(spec.brandId)?.shortName,
        totalCount: info.activeCount,
        locations: info.locations,
        totalRemainingG: info.totalRemainingG,
        unopenedCount: info.unopenedCount,
        openedCount: info.openedCount + info.inAmsCount,
      };
    }
    if (body.mode !== 'add' || this.db.scanMode !== 'add') {
      throw new HttpError(409, '已切到查库存，请返回入库模式再试');
    }
    if (
      !input ||
      typeof input.scanId !== 'string' ||
      !/^manual-[a-z0-9-]{10,60}$/i.test(input.scanId) ||
      input.replaceSpoolIds !== undefined ||
      (input.specId !== undefined && typeof input.specId !== 'string')
    ) {
      throw new HttpError(400, '录入信息不完整，请重新选款');
    }
    if (this.scans.has(input.scanId)) throw new HttpError(409, '这次已经入库，请先核对库存');
    let added: ReturnType<InventoryDB['confirmLabel']>;
    try {
      added = this.ledger.commit(
        ticket,
        input.scanId,
        'mobile',
        'confirmed',
        () => this.db.confirmLabel({ ...input, extra: undefined }),
        (s) => s.colorCode || s.colorName,
      );
    } catch (err) {
      if (err instanceof Error && /^(目录有变化|有多款同名颜色|色号请填写|请核对线径)/.test(err.message)) {
        throw new HttpError(400, err.message);
      }
      throw new HttpError(400, userGuide(err, 'database'));
    }
    const { spec, spools } = added;
    const spoolIds = spools.map((s) => s.id);
    for (const sid of spoolIds) this.rememberRoll(sid);
    const code = spec.colorCode || spec.colorName;
    this.rememberScan(input.scanId, {
      kind: 'manual_scan',
      source: 'mobile',
      rawText: code,
      specId: spec.id,
      confirmed: true,
      stocked: {
        specId: spec.id,
        format: input.format,
        netWeightG: spools[0].initialWeightG,
        matchReason: 'confirmed',
        spoolIds,
      },
    });
    this.onEvent({ type: 'scan_added', code, spec, spool: spools[0], state: this.db.getState() });
    const summary = this.db.getSpecInventorySummary(spec.id);
    return {
      status: 'added',
      spec,
      scanId: input.scanId,
      spoolIds,
      format: input.format,
      matchReason: 'confirmed',
      brandName: this.db.getBrandById(spec.brandId)?.shortName,
      totalCount: summary.activeCount,
      locations: summary.locations,
    };
  }

  confirmLabel(
    rawInput: LabelConfirmInput,
    source: 'mobile' | 'desktop' = 'desktop',
    ticket?: StockRequest,
  ): OcrResultPayload & { state: DatabaseSchema } {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new HttpError(400, '提交的信息不完整，请刷新页面后重试');
    }

    const scanId = typeof rawInput.scanId === 'string' ? rawInput.scanId.trim() : '';
    if (!scanId) {
      throw new HttpError(400, '缺少本次识别编号，请重新扫描耗材标签');
    }

    const record = this.scans.get(scanId);
    if (!record) {
      throw new HttpError(404, '这次识别记录已过期或不存在，请重新扫描标签');
    }
    this.ledger.check(record.epoch);
    if (record.kind !== 'third_party' || !record.parsed) {
      throw new HttpError(400, '这次扫描不需要确认，如需再加一卷请直接再扫或点“同款 +1”');
    }
    if (source === 'mobile' && record.source !== 'mobile') {
      throw new HttpError(403, '只能确认当前手机扫描产生的标签，请重新扫描');
    }

    if (record.confirmed) {
      throw new HttpError(409, '这次识别已经确认入库过了，如需再加一卷请点“同款 +1”或重新扫描');
    }

    let replaceIds: string[] = [];
    if (rawInput.replaceSpoolIds !== undefined) {
      if (!Array.isArray(rawInput.replaceSpoolIds)) {
        throw new HttpError(400, '待修改的库存编号不对，请刷新后重试');
      }
      const cleaned = rawInput.replaceSpoolIds.map((id) => (typeof id === 'string' ? id.trim() : ''));
      if (cleaned.some((id) => !id) || cleaned.length > 50) {
        throw new HttpError(400, '待修改的库存编号不对，请刷新后重试');
      }
      replaceIds = Array.from(new Set(cleaned));
    }

    if (record.autoAdded && replaceIds.length === 0) {
      throw new HttpError(409, '这次识别已经自动入库，若要修改请从结果条点“改一下”');
    }

    if (replaceIds.length > 0) {
      if (source === 'mobile' && replaceIds.some((id) => !this.sessionSpoolIds.has(id))) {
        throw new HttpError(403, '只能修改本次手机扫描刚入库的耗材，其他库存请在电脑上修改');
      }
      if (
        !record.stocked ||
        replaceIds.length !== record.stocked.spoolIds.length ||
        replaceIds.some((id) => !record.stocked!.spoolIds.includes(id))
      )
        throw new HttpError(403, '只能修正本次识别对应的料卷');
      this.guardScannedRolls(replaceIds);
      const currentSpoolIds = new Set(this.db.getSpools().map((s) => s.id));
      if (replaceIds.some((id) => !currentSpoolIds.has(id))) {
        throw new HttpError(409, '原来的入库记录已经被撤销或删除，请重新扫描后再试');
      }
    }

    const normalizedInput: LabelConfirmInput = {
      ...rawInput,
      scanId,
      replaceSpoolIds: replaceIds.length > 0 ? replaceIds : undefined,
    };

    let confirmed: { spec: FilamentSpec; spools: SpoolItem[] };
    try {
      const { raw, words } = record.parsed;
      confirmed = this.ledger.commit(ticket, scanId, source, 'confirmed', () =>
        this.db.confirmLabel(normalizedInput, { raw, words }),
      );
    } catch (err) {
      if (err instanceof Error && /^(有多款同名颜色|色号请填写|请核对线径)/.test(err.message))
        throw new HttpError(400, err.message);
      logError('companion:confirmLabel', err);
      const isSystemError = err instanceof Error && typeof (err as NodeJS.ErrnoException).code === 'string';
      throw new HttpError(isSystemError ? 500 : 400, userGuide(err, 'database'));
    }

    const spec = confirmed.spec;
    const spoolIds = confirmed.spools.map((s) => s.id);
    if (source === 'mobile') {
      for (const oldId of replaceIds) this.sessionSpoolIds.delete(oldId);
      for (const id of spoolIds) this.rememberRoll(id);
    }

    record.confirmed = true;
    record.specId = spec.id;
    record.stocked = {
      specId: spec.id,
      format: normalizedInput.format,
      netWeightG: confirmed.spools[0].initialWeightG,
      matchReason: 'confirmed',
      spoolIds,
    };
    record.parsed = {
      ...record.parsed,
      draft: {
        ...record.parsed.draft,
        diameterMm: diameterOf(spec),
        colorCode: spec.colorCode,
        specId: spec.id,
        brandId: spec.brandId,
        material: spec.material,
        series: spec.series,
        colorName: spec.colorName,
        colorNameEn: spec.colorNameEn,
        colorHex: spec.colorHex,
        finish: spec.finish ?? record.parsed.draft.finish,
        netWeightG: confirmed.spools[0].initialWeightG,
        format: normalizedInput.format,
        missing: [],
      },
    };

    const brand = this.db.getBrandById(spec.brandId);
    const brandName = brand?.shortName ?? brand?.name ?? '自定义';
    const summary = this.db.getSpecInventorySummary(spec.id);
    const nextState = this.db.getState();

    if (source === 'mobile') {
      this.onEvent({
        type: 'ocr_added',
        spec,
        spool: confirmed.spools[0],
        format: normalizedInput.format,
        rawText: record.rawText,
        count: spoolIds.length,
        state: nextState,
      });
    }

    return {
      status: 'added',
      scanId,
      spoolIds,
      spec,
      brandName,
      format: normalizedInput.format,
      matchReason: 'confirmed',
      totalCount: summary.activeCount,
      unopenedCount: summary.unopenedCount,
      openedCount: summary.openedCount + summary.inAmsCount,
      totalRemainingG: summary.totalRemainingG,
      locations: summary.locations,
      rawText: record.rawText,
      state: nextState,
    };
  }
}
