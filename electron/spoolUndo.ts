import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isFeed } from '../src/shared/feeds';
import type { AppSettings, SpoolItem } from '../src/shared/types';

/** 失败回滚会从 JSON 重建可选字段。缺失与 undefined 在持久化模型中等价。 */
export function unchangedSpool(left?: SpoolItem, right?: SpoolItem) {
  if (isDeepStrictEqual(left, right)) return true;
  if (!left || !right || left.updatedAt !== right.updatedAt) return false;
  return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)));
}

interface Change {
  id: string;
  before?: SpoolItem;
  after?: SpoolItem;
  index: number;
}

// 渲染进程只获得一次性凭条，不接收也不提交用于回滚的料卷快照。
export class SpoolUndoJournal {
  private readonly entries = new Map<string, { changes: Change[]; validUntil: number }>();

  remember(before: SpoolItem[], after: SpoolItem[]) {
    const old = new Map(before.map((sp, index) => [sp.id, { sp, index }]));
    const changes: Change[] = [];
    for (const sp of after) {
      const original = old.get(sp.id);
      old.delete(sp.id);
      if (unchangedSpool(original?.sp, sp)) continue;
      changes.push({
        id: sp.id,
        before: original?.sp,
        after: structuredClone(sp),
        index: original?.index ?? -1,
      });
    }
    for (const { sp, index } of old.values()) changes.push({ id: sp.id, before: sp, index });
    if (!changes.length) return;
    const key = randomUUID();
    this.entries.set(key, { changes, validUntil: Date.now() + 60_000 });
    while (this.entries.size > 20) this.entries.delete(this.entries.keys().next().value!);
    return key;
  }

  clear() {
    this.entries.clear();
  }
  forget(key: string) {
    this.entries.delete(key);
  }

  rename(from: string, to: string) {
    for (const { changes } of this.entries.values()) {
      for (const { before, after } of changes)
        for (const sp of [before, after]) {
          if (!sp) continue;
          if (sp.location === from) sp.location = to;
          if (sp.returnLocation === from) sp.returnLocation = to;
          if (sp.externalFeed?.sourceLocation === from) sp.externalFeed.sourceLocation = to;
        }
    }
  }

  restore(key: string, spools: SpoolItem[], settings: AppSettings, now: string) {
    const entry = this.entries.get(key);
    if (!entry || entry.validUntil < Date.now()) throw new Error('撤销已过期，请核对当前库存');
    const current = new Map(spools.map((s) => [s.id, s]));
    const replacements = new Map<string, SpoolItem | undefined>();
    for (const { id, before, after } of entry.changes) {
      if (!unchangedSpool(current.get(id), after))
        throw new Error('耗材已变更，未撤销。请核对最新余量和位置');
      if (before) {
        for (const loc of [before.location, before.returnLocation, before.externalFeed?.sourceLocation]) {
          if (loc && !isFeed(loc) && !settings.locations.includes(loc))
            throw new Error('原收纳位置已删除，未撤销');
        }
      }
      const restored = before && { ...structuredClone(before), updatedAt: now };
      // 换卷后再撤销也属于一次新的物理绑定，进行中的任务必须重新核对。
      if (restored?.externalFeed && before?.externalFeed?.bindingId !== after?.externalFeed?.bindingId)
        restored.externalFeed.bindingId = randomUUID();
      if (restored?.amsSlot && (before?.location !== after?.location || before?.specId !== after?.specId))
        restored.amsSlot.bindingId = randomUUID();
      replacements.set(id, restored);
    }
    const next = spools.flatMap((sp) => (replacements.has(sp.id) ? (replacements.get(sp.id) ?? []) : sp));
    for (const { id, index, after } of entry.changes) {
      if (!after) next.splice(index, 0, replacements.get(id)!);
    }
    return next;
  }
}
