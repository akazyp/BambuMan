import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InventoryDB } from '../electron/db';
import { BambuPrinterService } from '../electron/bambuMqtt';
import { externalLabel, feedChoices } from '../src/shared/feeds';

// 在临时库存回放 P2S 打印期间的槽位信息，不连接设备、不触发打印完成事件。
export function checkAmsReplacement() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-ams-replacement-'));
  try {
    let db = new InventoryDB(dir);
    db.updateSettings({
      printer: {
        ip: '127.0.0.1',
        serial: 'LOCAL',
        accessCode: 'test',
        autoConnect: false,
        autoSyncToInventory: true,
        autoCreateMissing: false,
        autoDeductThirdPartyOnFinish: false,
      },
    });
    const add = (specId: string, remainingG: number, tag?: string) => {
      const s = db.quickAddBySpecId(specId, { status: 'opened' }).spools[0];
      db.updateSpool(s.id, { trayUuid: tag, remainingG });
      return s.id;
    };
    const roll = (id: string) => db.getState().spools.find((s) => s.id === id)!;
    const service = () => new BambuPrinterService({ db, onEvent: () => {} });
    let printer = service();
    const online = () => ({ ...printer.getStatus(), connectionState: 'connected' as const });
    const report = (tray: object[], msg = 0) => {
      const p = {
        msg,
        gcode_state: 'RUNNING',
        ams: { tray_now: '0', tray_exist_bits: 'f', ams: [{ id: '0', tray }] },
      };
      printer['handleReportMessage'](JSON.stringify({ print: p }));
    };
    const place = (id: string, location: string, replaceId?: string) =>
      db.moveSpool(
        {
          spoolId: id,
          updatedAt: roll(id).updatedAt,
          location,
          replaceId,
          returnTo: '未分配',
        },
        [online()],
      );
    const at = (id: number) => printer.getStatus().amsUnits[0].trays.find((t) => t.trayId === id)!;
    const slot = (n: number) => 'AMS 槽位 ' + n;
    const tagged = (n: number, id: string, remain: number) => ({
      id: String(n - 1),
      tray_type: 'PLA',
      tray_uuid: roll(id).trayUuid,
      remain,
    });
    const red = add('bambu-10200', 500, 'A123456789');
    const orange = add('bambu-16401', 1000, 'B123456789');
    const yellow = add('bambu-10400', 370, 'C123456789');
    const black = add('bambu-11101', 200, 'D123456789');
    const white = add('bambu-10100', 940, 'E123456789');
    const cf = add(
      db.addSpec({
        brandId: 'esun',
        series: 'PETG-CF',
        material: 'PETG',
        colorName: '炭黑',
        colorHex: '#111111',
      }).spec.id,
      1000,
    );
    place(cf, externalLabel(1));
    const ext = JSON.parse(JSON.stringify(roll(cf)));
    const preset = { id: '1', state: 11, tray_type: 'PETG-CF', tray_info_idx: 'GFG98', remain: -1 };
    const unknown = { id: '3', state: 9 };
    const full = [tagged(1, black, 20), preset, tagged(3, white, 94), tagged(4, yellow, 37)];
    report(full);
    printer.syncToInventory();
    assert.equal(roll(yellow).location, slot(4));
    assert.equal(at(1).matchedSpoolId, undefined);
    const hints = () => feedChoices(db.getState(), [online()]).groups[0].hints!;
    assert.equal(hints()[slot(2)], '设备设置 PETG-CF');

    // 增量报文不清除现有标签。完整报文只有状态时，不再沿用旧余量，也不搬动库存。
    report([{ id: '3', state: 9 }], 1);
    assert.ok(at(3).hasValidUuid);
    report([...full.slice(0, 3), unknown]);
    assert.equal(at(3).hasValidUuid, false);
    printer.syncToInventory();
    assert.equal(roll(yellow).location, slot(4));
    place(red, slot(2));
    place(orange, slot(4), yellow);
    const checkManual = () => {
      assert.equal(at(1).matchedSpoolId, red);
      assert.equal(at(3).matchedSpoolId, orange);
      assert.equal(roll(yellow).location, '未分配');
      assert.equal(roll(yellow).remainingG, 370);
      assert.equal(roll(red).remainingG, 500);
      assert.equal(roll(orange).remainingG, 1000);
      assert.equal(roll(red).location, slot(2));
      assert.equal(roll(orange).location, slot(4));
      assert.equal(roll(orange).trayUuid, 'B123456789');
      assert.equal(roll(black).location, slot(1));
      assert.equal(roll(white).location, slot(3));
      assert.equal(hints()[slot(2)], '手动登记 · 待识别');
      assert.equal(hints()[slot(4)], '手动登记 · 待识别');
      assert.deepEqual(JSON.parse(JSON.stringify(roll(cf))), ext);
      assert.equal(db.getState().spools.length, 6);
    };
    printer.syncToInventory();
    checkManual();
    db.updateSpool(red, { notes: '核对余量' });
    for (let i = 0; i < 3; i++) {
      report(full);
      printer.syncToInventory();
      checkManual();
    }
    db = new InventoryDB(dir);
    printer = service();
    report(full);
    printer.syncToInventory();
    checkManual();

    report([tagged(2, red, 49), tagged(4, orange, 99)]);
    printer.syncToInventory();
    assert.equal(roll(red).remainingG, 490);
    assert.equal(roll(orange).remainingG, 990);
    assert.equal(roll(red).amsSlot?.manual, undefined);
    assert.equal(roll(orange).amsSlot?.manual, undefined);
    assert.equal(hints()[slot(2)], undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(roll(cf))), ext);
    report([{ id: '1' }]);
    printer.syncToInventory();
    assert.equal(roll(red).location, slot(2), '占用位为有料，不能将只含 id 的上报误作空槽');
    printer['handleReportMessage'](
      JSON.stringify({
        print: {
          msg: 0,
          ams: { tray_now: '0', tray_exist_bits: 'd', ams: [{ id: '0', tray: [{ id: '1' }] }] },
        },
      }),
    );
    printer.syncToInventory();
    assert.equal(roll(red).location, '未分配');

    // 先登记在设备还未报告有料的槽，重复空状态不能立刻撤销用户登记。
    place(red, slot(2));
    printer.syncToInventory();
    assert.equal(roll(red).location, slot(2));
    report([tagged(2, yellow, 35)]);
    printer.syncToInventory();
    assert.equal(roll(yellow).location, slot(2));
    assert.equal(roll(red).location, '未分配');
    assert.equal(db.getState().spools.filter((s) => s.location === slot(2)).length, 1);
    assert.equal(db.getState().printDeductions?.length, 0);
    console.log(
      'AMS replacement PASS: partial report, pending tags, restart, new RFID, empty slot, external roll',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
