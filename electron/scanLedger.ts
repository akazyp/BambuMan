import { createHash } from 'node:crypto';
import type { FilamentSpec, OcrResultPayload, ScanMode, SpoolItem } from '../src/shared/types';
import type { InventoryDB } from './db';

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
export interface StockRequest {
  epoch: string;
  operationId: string;
  requestHash: string;
}

type Added = { spec: FilamentSpec; spools: SpoolItem[] };

// 手机端每次主动入库生成一个编号。网络重发复用编号，查到回执只返回当时的卷号。
export class ScanLedger {
  constructor(private readonly db: InventoryDB) {}

  check(epoch: unknown, mode: ScanMode = 'add') {
    if (epoch !== this.db.scanEpoch || (mode === 'add' && this.db.scanMode !== 'add')) {
      throw new HttpError(409, '扫码模式已变更，请核对当前模式和库存后再操作');
    }
  }

  request(epoch: unknown, operationId: unknown, route: string, body: unknown): StockRequest {
    this.check(epoch);
    if (typeof operationId !== 'string' || !/^[a-z0-9-]{10,96}$/i.test(operationId)) {
      throw new HttpError(400, '缺少入库操作编号，请刷新手机页面后重试');
    }
    return {
      epoch: this.db.scanEpoch,
      operationId,
      requestHash: createHash('sha256').update(route).update(JSON.stringify(body)).digest('hex'),
    };
  }

  replay(ticket: StockRequest): OcrResultPayload | undefined {
    this.check(ticket.epoch);
    const receipt = this.db.getReceipt(ticket.operationId);
    if (!receipt) return;
    if (receipt.requestHash !== ticket.requestHash)
      throw new HttpError(409, '本次操作与已保存的信息不一致，请先核对库存');
    const spec = this.db.getSpecById(receipt.specId);
    if (!spec || receipt.spoolIds.some((id) => this.db.getSpool(id)?.specId !== spec.id)) {
      throw new HttpError(409, '上次入库的料卷已修改或撤销，请先核对库存');
    }
    const summary = this.db.getSpecInventorySummary(spec.id);
    return {
      status: 'added',
      replayed: true,
      scanId: receipt.scanId,
      spoolIds: receipt.spoolIds,
      spec: { ...spec, netWeightG: receipt.netWeightG },
      format: receipt.format,
      matchReason: receipt.matchReason,
      brandName: this.db.getBrandById(spec.brandId)?.shortName,
      totalCount: summary.activeCount,
      unopenedCount: summary.unopenedCount,
      openedCount: summary.openedCount + summary.inAmsCount,
      locations: summary.locations,
      totalRemainingG: summary.totalRemainingG,
    };
  }

  commit(
    ticket: StockRequest | undefined,
    scanId: string,
    source: 'mobile' | 'desktop',
    reason: OcrResultPayload['matchReason'],
    work: () => Added,
    code?: (spec: FilamentSpec) => string,
  ): Added {
    if (ticket) {
      this.check(ticket.epoch);
      if (this.db.getReceipt(ticket.operationId)) throw new HttpError(409, '本次入库已保存，请核对库存');
    } else if (this.db.scanMode !== 'add') throw new HttpError(409, '当前为查库存模式，未入库');
    return this.db.transaction(() => {
      const added = work();
      const { spec, spools } = added;
      if (!spools.length) throw new HttpError(409, '未找到要入库的耗材');
      const barcode = code ? code(spec) : spec.colorCode ? 'OCR:' + spec.colorCode : 'OCR:TAG';
      this.db.addScanLog({ barcode, specId: spec.id, action: 'added', source });
      if (ticket)
        this.db.recordReceipt({
          operationId: ticket.operationId,
          requestHash: ticket.requestHash,
          scanId,
          specId: spec.id,
          spoolIds: spools.map((s) => s.id),
          format: spools[0].format,
          netWeightG: spools[0].initialWeightG,
          matchReason: reason,
        });
      return added;
    });
  }
}
