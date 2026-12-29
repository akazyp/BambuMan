import assert from 'node:assert/strict';
import { InventoryDB } from '../electron/db';
import { isLocalPrinterIp, parsePrinterIdentity } from '../electron/printerDiscovery';
import { externalLabel, feedChoices } from '../src/shared/feeds';
import { printerLabel, printerProfiles } from '../src/shared/printers';

export function checkPrinterIdentity(dir: string) {
  const serialA = '22E000000001234';
  const serialB = '22E111111111234';
  const reply = (usn: string) =>
    Buffer.from(
      [
        'HTTP/1.1 200 OK',
        'ST: urn:bambulab-com:device:3dprinter:1',
        'usn: ' + usn,
        "DevName.bambu.com: 工坊's P2S",
        'DevModel.bambu.com: N7',
        '',
        '',
      ].join('\r\n'),
    );
  const info = parsePrinterIdentity(reply(serialA.toLowerCase()))!;
  assert.equal(info.serial, serialA);
  assert.equal(printerLabel({ ...info, name: '本地名' }), '本地名');
  assert.equal(printerLabel(info), "工坊's P2S");
  assert.equal(printerLabel({ serial: serialA }), 'P2S · 1234');
  assert.equal(printerLabel({ serial: 'SAMPLEX5678' }), '拓竹 · 5678');
  assert.equal(parsePrinterIdentity(reply('')), null);
  assert.equal(parsePrinterIdentity(reply(serialA + '\r\nUSN: ' + serialB)), null);
  assert.equal(parsePrinterIdentity(Buffer.from('unrelated')), null);
  assert.ok(isLocalPrinterIp('192.168.1.12') && isLocalPrinterIp('172.31.0.1'));
  assert.ok(
    !isLocalPrinterIp('8.8.8.8') && !isLocalPrinterIp('255.255.255.255') && !isLocalPrinterIp('example.org'),
  );

  const db = new InventoryDB(dir);
  // 老版仅有一台，无 printerNo，无设备名。
  const first = {
    serial: serialA,
    name: '工坊',
    ip: '192.168.1.10',
    accessCode: 'test-access-a',
    autoConnect: false,
    autoSyncToInventory: true,
    autoCreateMissing: false,
    autoDeductThirdPartyOnFinish: true,
  };
  db.updateSettings({ printer: first });
  const second = db.savePrinter(
    { ...first, serial: serialB, ip: '192.168.1.11', accessCode: 'test-access-b' },
    { ...info, serial: serialB },
  );
  assert.equal(second.printerNo, 2);
  const spec = db.addSpec({
    brandId: 'esun',
    material: 'PLA',
    series: 'PLA',
    colorName: '测试蓝',
    colorHex: '#0088FF',
  }).spec;
  for (const slot of ['AMS 槽位 1', 'AMS 槽位 1 · 2号机', 'AMS 2 槽位 1 · 2号机']) {
    const roll = db.quickAddBySpecId(spec.id).spools[0];
    db.assignSpoolToAmsSlot(roll.id, slot);
    db.deductThirdPartyPrintUsage({
      jobKey: slot,
      subtaskName: '示例',
      printerNo: slot.includes('2号机') ? 2 : 1,
      usageBySlotLabel: new Map([[slot, 18]]),
    });
  }
  const original = new InventoryDB(dir).getState();
  assert.equal(original.printDeductions?.length, 3);
  assert.ok(db.rememberPrinterIdentity(first, info));
  assert.ok(!db.rememberPrinterIdentity(first, info));
  const moved = db.savePrinter({
    ...first,
    serial: ' ' + serialA.toLowerCase() + ' ',
    ip: '192.168.1.12',
    name: '重复录入',
    autoConnect: true,
  });
  assert.equal(moved.printerNo, 1);
  assert.equal(moved.name, '工坊');
  assert.equal(moved.autoConnect, false);
  assert.equal(moved.deviceName, info.deviceName);
  assert.ok(!db.rememberPrinterIdentity(first, { ...info, deviceName: '迟到的响应' }));
  assert.throws(() => db.savePrinter({ ...moved, serial: serialB }), /改绑/);
  assert.throws(() => db.savePrinter({ ...moved, ip: second.ip }), /地址/);
  assert.throws(() => db.savePrinter(moved, { ...info, serial: serialB }), /序列号不符/);
  assert.throws(() => db.savePrinter({ ...moved, printerNo: undefined, serial: '+' }), /序列号/);
  const renamed = db.savePrinter({ ...moved, name: '' }, { ...info, deviceName: '新的设备名' });
  assert.equal(printerLabel(renamed), '新的设备名');
  const reloaded = new InventoryDB(dir).getState();
  assert.deepEqual(
    printerProfiles(reloaded.settings).map((p) => p.serial),
    [serialA, serialB],
  );
  assert.equal(reloaded.settings.printer?.ip, moved.ip);
  assert.deepEqual(reloaded.spools, original.spools);
  assert.deepEqual(reloaded.printDeductions, original.printDeductions);
  const newIp = '192.168.1.30';
  assert.equal(db.rememberPrinterAddress(first, newIp, info), undefined);
  assert.equal(db.rememberPrinterAddress(renamed, newIp, { ...info, serial: serialB }), undefined);
  assert.equal(db.rememberPrinterAddress({ ...renamed, accessCode: 'stale' }, newIp, info), undefined);
  assert.throws(() => db.rememberPrinterAddress(renamed, second.ip, info), /地址/);
  const recovered = db.rememberPrinterAddress(renamed, newIp, info)!;
  assert.equal(recovered.ip, newIp);
  assert.equal(recovered.printerNo, renamed.printerNo);
  assert.equal(recovered.autoConnect, renamed.autoConnect);
  assert.equal(db.rememberPrinterAddress(renamed, renamed.ip, info), undefined);
  assert.deepEqual(new InventoryDB(dir).getState().spools, original.spools);
  const exported = db.exportJson();
  assert.ok(!exported.includes('test-access-'));
  assert.ok(db.importJson(exported, 'replace').ok);
  assert.deepEqual(db.getState().spools, original.spools);
  const reordered = new InventoryDB(dir + '-reordered');
  reordered.savePrinter({ ...second, printerNo: undefined });
  reordered.savePrinter(first);
  assert.ok(reordered.importJson(exported, 'replace').ok);
  const restored = reordered.getState();
  for (const spool of original.spools) {
    const copy = restored.spools.find((s) => s.id === spool.id)!;
    const expected = spool.amsSlot!.printerNo === 1 ? 2 : 1;
    assert.equal(copy.amsSlot?.printerNo, expected);
    assert.equal(copy.amsSlot?.amsId, spool.amsSlot?.amsId);
    assert.equal(copy.remainingG, spool.remainingG);
    const record = restored.printDeductions!.find((r) => r.items[0].spoolId === spool.id)!;
    assert.equal(record.printerNo, expected);
    assert.equal(record.items[0].slotLabel, copy.location);
  }
  // 两台同名设备分别使用同款外挂，恢复到机号互换的电脑，不能串卷或丢失实物位置。
  const [a, b, spare] = db.quickAddBySpecId(spec.id, { count: 3 }).spools;
  db.moveSpool({
    spoolId: a.id,
    updatedAt: a.updatedAt,
    location: externalLabel(1),
    sourceLocation: '1号防潮箱',
  });
  db.moveSpool({ spoolId: b.id, updatedAt: b.updatedAt, location: externalLabel(2) });
  assert.throws(
    () => db.moveSpool({ spoolId: spare.id, updatedAt: spare.updatedAt, location: externalLabel(1) }),
    /变更/,
  );
  assert.throws(
    () => db.moveSpool({ spoolId: spare.id, updatedAt: spare.updatedAt, location: externalLabel(3) }),
    /有效/,
  );
  assert.throws(() => db.updateSettings({ defaultScanLocation: externalLabel(1) }), /收纳/);
  db.renameLocation('1号防潮箱', '烘干箱');
  const active = db.getState().spools.find((s) => s.id === a.id)!;
  assert.equal(active.externalFeed?.sourceLocation, '烘干箱');
  assert.throws(
    () => db.updateSettings({ locations: db.getState().settings.locations.filter((n) => n !== '烘干箱') }),
    /使用/,
  );
  const mobile = feedChoices(db.getState(), [
    {
      printerNo: 1,
      connectionState: 'connected',
      gcodeState: 'RUNNING',
      activeTrayGlobalIdx: 254,
      amsUnits: [],
    },
  ]);
  assert.equal(mobile.groups[0].active, externalLabel(1));
  assert.equal(mobile.groups[1].active, undefined);
  assert.ok(![serialA, serialB, first.accessCode, second.ip].some((x) => JSON.stringify(mobile).includes(x)));
  db.syncAmsTrays([], { autoCreateMissing: false, printerNo: 1 });
  assert.equal(
    db.getState().spools.find((s) => s.id === a.id)?.externalFeed?.bindingId,
    active.externalFeed?.bindingId,
  );
  const consumption = {
    jobKey: 'ext',
    subtaskName: '测试',
    printerNo: 1,
    usageBySlotLabel: new Map([[externalLabel(1), 86]]),
  };
  assert.equal(db.deductThirdPartyPrintUsage(consumption).changed, false);
  assert.equal(
    db.deductThirdPartyPrintUsage({ ...consumption, externalBindingId: active.externalFeed?.bindingId })
      .changed,
    true,
  );
  assert.ok(reordered.importJson(db.exportJson(), 'replace').ok);
  const checked = new InventoryDB(dir + '-reordered').getState();
  assert.equal(checked.spools.find((s) => s.id === a.id)?.location, externalLabel(2));
  assert.equal(checked.spools.find((s) => s.id === a.id)?.remainingG, 914);
  assert.equal(checked.spools.find((s) => s.id === b.id)?.location, externalLabel(1));
  assert.equal(
    checked.printDeductions?.find((r) => r.jobKey === 'ext')?.items[0].slotLabel,
    externalLabel(2),
  );
  console.log(
    '   OK: external feed backup, multi-printer, privacy, occupancy, no AMS unloading, dryer and mass.',
  );
  console.log(
    '   OK: LAN name, full serial identity, equal suffix, IP changes, aliases, conflict guards, stock and slot retention.',
  );
}
