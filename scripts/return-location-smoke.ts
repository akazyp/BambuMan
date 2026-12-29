import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BambuPrinterService } from '../electron/bambuMqtt';
import { InventoryDB } from '../electron/db';
import { feedChoices } from '../src/shared/feeds';
import type { AmsTrayInfo, SpoolItem } from '../src/shared/types';

export function checkReturnLocation() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-return-'));
  try {
    let db = new InventoryDB(dir);
    const box = '1号防潮箱',
      other = '2号防潮箱',
      rack = '耗材货架';
    const slot = (i: number) => 'AMS 槽位 ' + i;
    const add = (location: string) =>
      db.quickAddBySpecId('bambu-10200', { status: 'opened', location }).spools[0].id;
    const roll = (id: string) => db.getState().spools.find((s) => s.id === id)!;
    const phone = (id: string) => feedChoices(db.getState()).rolls.find((s) => s.id === id)!;
    const move = (id: string, location: string, replaceId?: string, returnTo?: string) =>
      db.moveSpool({ spoolId: id, updatedAt: roll(id).updatedAt, location, replaceId, returnTo });
    const tray = (i: number, uuid: string, remainPct = 67): AmsTrayInfo => ({
      amsId: 0,
      trayId: i - 1,
      slotLabel: slot(i),
      trayType: 'PLA',
      traySubBrands: 'PLA Basic',
      trayUuid: uuid,
      hasValidUuid: true,
      trayColorHex: '#c22',
      trayInfoIdx: 'GFA00',
      remainPct,
      weightG: 1000,
    });
    const sync = (...trays: AmsTrayInfo[]) => db.syncAmsTrays(trays, { autoCreateMissing: false });
    const undo = (...before: SpoolItem[]) =>
      db.undoMove(before.map((s) => ({ before: s, updatedAt: roll(s.id).updatedAt })));

    // 同色同款按卷记忆，自动识别并换槽后再重启，余量更新不应覆盖来源。
    const a = add(box),
      b = add(other);
    const tagA = 'A00000001',
      tagB = 'B00000002';
    db.updateSpool(a, { trayUuid: tagA });
    db.updateSpool(b, { trayUuid: tagB });
    sync(tray(1, tagA), tray(2, tagB));
    sync(tray(3, tagA, 55), tray(1, tagB, 43));
    db = new InventoryDB(dir);
    assert.equal(roll(a).returnLocation, box);
    assert.equal(phone(b).returnLocation, other);
    db.syncAmsTrays([], { autoCreateMissing: false, reportedSlots: [{ printerNo: 1, amsId: 0, trayId: 2 }] });
    assert.equal(roll(a).location, box);
    assert.equal(roll(a).remainingG, 550);
    assert.equal(roll(b).location, slot(1));
    const renamed = '右侧防潮箱';
    db.renameLocation(other, renamed);
    assert.equal(phone(b).returnLocation, renamed);
    sync();
    assert.equal(roll(b).location, renamed);
    assert.equal(roll(b).remainingG, 430);

    // 换下旧卷默认回原处，新卷保持自己的来源。明确选的去向优先，包括未分配。
    move(a, slot(1));
    const beforeA = roll(a),
      beforeB = roll(b);
    move(b, slot(1), a);
    assert.equal(roll(a).location, box);
    assert.equal(roll(b).returnLocation, renamed);
    undo(beforeA, beforeB);
    assert.equal(roll(a).returnLocation, box);
    assert.equal(roll(b).location, renamed);
    move(b, slot(1), a, rack);
    assert.equal(roll(a).location, rack);
    db.assignSpoolToAmsSlot(a, slot(1));
    assert.equal(roll(b).location, renamed);
    assert.equal(roll(a).returnLocation, rack);
    move(a, slot(4));
    assert.equal(roll(a).returnLocation, rack);
    move(b, slot(4), a, '未分配');
    assert.equal(roll(a).location, '未分配');
    move(a, slot(3));
    sync();
    assert.equal(roll(a).location, '未分配');
    assert.equal(roll(b).location, renamed);

    // 在机时改归位位置，不改变当前槽位。识别标签、备份恢复和状态编辑后仍生效。
    move(b, slot(2));
    db.updateSpool(b, { returnLocation: box });
    assert.equal(roll(b).location, slot(2));
    assert.throws(() => db.updateSpool(b, { returnLocation: slot(3) }), /收纳位置/);
    assert.throws(() => db.updateSpool(b, { returnLocation: '不存在' }), /收纳位置/);
    sync(tray(2, tagB, 40));
    const copy = new InventoryDB(path.join(dir, 'restored'));
    assert.ok(copy.importJson(db.exportJson(), 'replace').ok);
    copy.syncAmsTrays([], { autoCreateMissing: false });
    assert.equal(copy.getState().spools.find((s) => s.id === b)!.location, box);
    db.updateSpool(b, { status: 'opened' });
    assert.equal(roll(b).location, box);
    db.updateSpool(b, { status: 'in_ams', location: slot(1) });
    db.updateSpool(b, { remainingG: 0 });
    assert.equal(roll(b).status, 'empty');
    assert.equal(roll(b).location, box);

    const c = add(rack);
    move(c, slot(1));
    const names = db.getState().settings.locations;
    db.updateSettings({ locations: names.filter((n) => n !== rack) });
    db.updateSettings({ locations: names });
    sync();
    assert.equal(roll(c).location, '未分配');
    assert.equal(db.getState().spools.length, 3);

    // 回放 P2S 的同一槽位。未识别、断续上报和确实取走可发送相同的 id、state。
    const printer = new BambuPrinterService({ db, onEvent: () => {} });
    const report = (tray: object[], bits?: string, msg = 0, now = '255', units = '1') => {
      printer['handleReportMessage'](
        JSON.stringify({
          print: {
            msg,
            ams: {
              tray_now: now,
              ams_exist_bits: units,
              tray_exist_bits: bits,
              ams: [{ id: '0', tray }],
            },
          },
        }),
      );
      assert.ok(printer.syncToInventory().ok);
    };
    const pending = [{ id: '3', state: 9 }];
    move(a, box);
    report([{ id: '3', tray_type: 'PLA', tray_uuid: tagA, remain: 44 }], 'f');
    assert.equal(roll(a).location, slot(4));
    report(pending, 'f');
    report(pending);
    report(pending, '?');
    report(pending, '7', 1);
    report(pending, '7', 0, '3');
    report(pending, '0', 0, '255', '0');
    assert.equal(roll(a).location, slot(4));
    assert.equal(roll(a).returnLocation, box);
    report(pending, '7');
    assert.equal(roll(a).location, box);
    assert.equal(roll(a).remainingG, 440);
    assert.equal(roll(a).trayUuid, tagA);
    console.log(
      'RETURN PASS: per spool, RFID, switch, partial unload, rename, restart, undo, override, backup, empty, deletion',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
