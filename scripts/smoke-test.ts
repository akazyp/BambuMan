import { readTextRecord } from '../electron/fileAccess';
import { addModelManifests } from './modelFixture';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import WebSocket from 'ws';
import { BAMBU_SPECS, BUILTIN_BRANDS, BUILTIN_SPECS } from '../src/shared/bambuCatalog';
import { colorDistanceLab, colorSimilarityPct, getColorFamily, isValidHex } from '../src/shared/colorUtils';
import { checkPrinterIdentity } from './printer-identity-smoke';
import { checkAmsReplacement } from './ams-replacement-smoke';
import { checkReturnLocation } from './return-location-smoke';
import { PrinterFleet } from '../electron/printerFleet';
import { BambuPrinterService } from '../electron/bambuMqtt';
import { InventoryDB } from '../electron/db';
import { exportRemappedThreeMf, parseThreeMfFile } from '../electron/threemf';
import { CompanionServer } from '../electron/companionServer';
import { ensureSelfSignedCert } from '../electron/tls';
import { runMultiBrandSmoke } from './multi-brand-smoke';
import { runLabelSmoke } from './label-smoke';
import { runParameterSmoke } from './parameter-smoke';

async function run() {
  runMultiBrandSmoke();
  checkAmsReplacement();
  checkReturnLocation();
  console.log('1) Checking built-in Bambu Lab catalog integrity...');
  assert.ok(BUILTIN_BRANDS.length >= 5, 'Should include Bambu Lab and starter brands');
  assert.ok(BUILTIN_SPECS.length >= 340, `Expected 340+ official Bambu specs, got ${BUILTIN_SPECS.length}`);
  const seenIds = new Set<string>();
  assert.ok(BUILTIN_SPECS.length - BAMBU_SPECS.length >= 900, 'Third-party catalogue should be bundled');
  const brandIds = new Set(BUILTIN_BRANDS.map((b) => b.id));
  for (const spec of BUILTIN_SPECS) {
    assert.ok(brandIds.has(spec.brandId), `Unknown brand on ${spec.id}`);
    assert.ok(!seenIds.has(spec.id), `Duplicate spec id: ${spec.id}`);
    seenIds.add(spec.id);
    assert.ok(isValidHex(spec.colorHex), `Invalid hex on ${spec.id}: ${spec.colorHex}`);
    if (spec.secondaryHex) {
      assert.ok(isValidHex(spec.secondaryHex), `Invalid secondaryHex on ${spec.id}`);
    }
    assert.ok(spec.colorName?.trim(), `Missing Chinese name on ${spec.id}`);
    if (spec.brandId !== 'bambu-lab') continue;
    assert.match(spec.colorCode ?? '', /^\d{5}$/, `Invalid 5-digit code on ${spec.id}: ${spec.colorCode}`);
    assert.ok(spec.colorName?.trim(), `Missing Chinese name on ${spec.id}`);
    assert.ok(spec.colorNameEn?.trim(), `Missing English name on ${spec.id}`);
  }
  const specMap = new Map(BUILTIN_SPECS.map((s) => [s.id, s]));
  assert.equal(specMap.get('bambu-30105')?.series, 'PETG Basic');
  assert.equal(specMap.get('bambu-30105')?.colorName, '黑色');
  assert.equal(specMap.get('bambu-30106')?.series, 'PETG Basic');
  assert.equal(specMap.get('bambu-30106')?.colorName, '白色');
  assert.equal(specMap.get('bambu-10501')?.series, 'PLA Basic');
  assert.equal(specMap.get('bambu-10501')?.colorName, '拓竹绿');
  assert.equal(specMap.get('bambu-33102')?.series, 'PETG HF');
  assert.equal(specMap.get('bambu-33102')?.colorName, '黑色');
  console.log(
    `   OK: ${BAMBU_SPECS.length} official Bambu + ${BUILTIN_SPECS.length - BAMBU_SPECS.length} third-party specs validated (incl. PETG Basic).`,
  );

  console.log('2) Checking CIELAB color math...');
  assert.equal(colorDistanceLab('#00AE42', '#00AE42'), 0);
  assert.equal(colorSimilarityPct('#00AE42', '#00AE42'), 100);
  const nearDist = colorDistanceLab('#1F2022', '#252629');
  const farDist = colorDistanceLab('#1F2022', '#F4F5F0');
  assert.ok(nearDist < farDist, 'Near dark colors should be closer than black vs white');
  assert.equal(getColorFamily('#F4F5F0'), '白/灰/黑');
  assert.equal(getColorFamily('#C12E1F'), '红/粉');
  assert.equal(getColorFamily('#00AE42'), '绿/青');
  console.log('   OK: Color math and family buckets validated.');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-smoke-'));
  try {
    console.log('3) Checking InventoryDB persistence, multi-brand, barcode binding, export/import...');
    const db = new InventoryDB(tmpRoot);
    assert.equal(db.getState().specs.length, BUILTIN_SPECS.length);

    // Quick add spool & verify reload
    const added = db.quickAddBySpecId('bambu-11101', { format: 'refill', location: '1号防潮箱', count: 2 });
    assert.equal(added.spools.length, 2);
    const spoolId = added.spools[0].id;
    const spoolId2 = added.spools[1].id;
    db.updateSpool(spoolId, {
      specId: 'bambu-10502',
      remainingG: 420,
      status: 'opened',
      notes: '从官方库更正到 PLA Basic 10502',
    });

    // Bulk reassign spools to another official spec
    db.reassignSpoolsSpec([spoolId, spoolId2], 'bambu-30105');

    // Official built-in specs must reject mutating identity fields directly
    assert.throws(
      () => db.updateSpec('bambu-10100', { colorHex: '#EFEFEF', colorName: '自定义玉白' }),
      /软件自带的颜色不能修改名称或颜色，请到库存里重新挑选/,
    );
    const unchangedOfficialSpec = db.getSpecById('bambu-10100');
    assert.equal(
      unchangedOfficialSpec?.colorHex,
      '#FFFFFF',
      'Rejected update must not change builtin colorHex',
    );
    assert.equal(
      unchangedOfficialSpec?.colorName,
      '玉石白',
      'Rejected update must not change builtin colorName',
    );
    // Binding barcodes on a builtin spec should still work
    db.bindBarcodeToSpec('6970000123456', 'bambu-10100');

    // Custom brand + spec (editing custom specs is allowed)
    const brandRes = db.addBrand({ name: '天瑞 Tinmorry', shortName: '天瑞', defaultSpoolTareG: 190 });
    const specRes = db.addSpec({
      brandId: brandRes.brand.id,
      material: 'PETG',
      series: 'PETG Eco',
      colorName: '深海蓝',
      colorHex: '#0F4C81',
      barcodes: ['6979999000011'],
    });
    db.updateSpec(specRes.spec.id, { colorName: '深海蓝（新版）' });
    assert.equal(db.findSpecByBarcode('6979999000011')?.id, specRes.spec.id);
    assert.equal(db.findSpecByBarcode('10100')?.id, 'bambu-10100');

    // Reload from disk to confirm atomic persistence
    const dbReloaded = new InventoryDB(tmpRoot);
    const reloadedSpool = dbReloaded.getState().spools.find((s) => s.id === spoolId);
    const reloadedSpool2 = dbReloaded.getState().spools.find((s) => s.id === spoolId2);
    assert.ok(reloadedSpool && reloadedSpool2, 'Spools should survive DB reload');
    assert.equal(reloadedSpool.specId, 'bambu-30105', 'Bulk reassigned specId should persist');
    assert.equal(reloadedSpool2.specId, 'bambu-30105', 'Second bulk reassigned specId should persist');
    assert.equal(reloadedSpool.remainingG, 420);
    assert.equal(reloadedSpool.status, 'opened');
    assert.equal(dbReloaded.findSpecByBarcode('6979999000011')?.colorName, '深海蓝（新版）');

    const officialSpec = dbReloaded.getSpecById('bambu-10100');
    assert.equal(officialSpec?.colorHex, '#FFFFFF', 'Official hex stays locked');
    assert.equal(officialSpec?.colorName, '玉石白', 'Official name stays locked');
    assert.ok(officialSpec?.barcodes.includes('6970000123456'), 'Bound barcode persists');

    // Export / merge catalog import round-trip
    const backupJson = dbReloaded.exportJson();
    const otherDir = path.join(tmpRoot, 'other');
    const dbOther = new InventoryDB(otherDir);
    const mergeRes = dbOther.importJson(backupJson, 'merge_catalog');
    assert.equal(mergeRes.ok, true);
    assert.equal(mergeRes.addedBrands, 1);
    assert.equal(mergeRes.addedSpecs, 1);
    console.log('   OK: InventoryDB passed all checks.');

    console.log('3b) Checking user data / catalogue separation, migration & recovery...');
    const legacyDir = path.join(tmpRoot, 'legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    const v1 = db.getState();
    const mkSpool = (id: string, specId: string) => ({ ...v1.spools[0], id, specId });
    const retired = { ...BUILTIN_SPECS[0], id: 'bambu-00000', colorCode: '00000', colorName: '已下架色' };
    const legacyPrinter = {
      ip: '192.0.2.9',
      serial: 'S1',
      accessCode: '87654321',
      autoConnect: false,
      autoSyncToInventory: true,
      autoCreateMissing: true,
    };
    fs.writeFileSync(
      path.join(legacyDir, 'bambuman-db.json'),
      JSON.stringify({
        ...v1,
        specs: [...v1.specs, retired],
        spools: [mkSpool('a', 'bambu-10100'), mkSpool('b', 'bambu-00000')],
        settings: { ...v1.settings, printer: legacyPrinter },
      }),
    );
    const migrated = new InventoryDB(legacyDir);
    const userFile = path.join(legacyDir, 'user-data.json');
    assert.ok(fs.existsSync(path.join(legacyDir, 'bambuman-db.json')), 'Legacy file must be kept');
    assert.equal(migrated.getState().spools.length, 2);
    assert.equal(
      migrated.getSpecById('bambu-00000')?.colorName,
      '已下架色',
      'Retired catalogue color in use must survive',
    );
    assert.ok(
      migrated.getSpecById('bambu-10100')?.barcodes.includes('6970000123456'),
      'Barcodes on catalogue colors must migrate',
    );
    const persisted = readTextRecord(userFile, 64 * 1024 * 1024, 'Invalid test inventory');
    const stored = JSON.parse(persisted.text);
    assert.equal(stored.schemaVersion, 2);
    assert.equal(stored.specs, undefined, 'Catalogue must not be written into user data');
    assert.ok(
      stored.usedSpecs.length <= 3 && stored.customSpecs.length === 1 && stored.customBrands.length === 1,
    );
    assert.equal(persisted.mode & 0o077, 0, 'User data must be private to the user');
    assert.ok(
      new InventoryDB(legacyDir).getSpecById('bambu-00000'),
      'Retired color must survive a second launch',
    );

    // Backups never carry the access code; restoring keeps this computer's printer
    const exported = migrated.exportJson();
    assert.ok(!exported.includes('87654321'));
    migrated.quickAddBySpecId('bambu-10101', { count: 1 });
    assert.equal(migrated.importJson(exported, 'replace').ok, true);
    assert.equal(migrated.getState().spools.length, 2);
    assert.equal(migrated.getSettings().printer?.accessCode, '87654321');
    assert.equal(migrated.importJson('{"hello":1}', 'replace').ok, false);
    assert.equal(migrated.getState().spools.length, 2, 'A bad backup must not touch data');

    // Damaged file: recover from backup and keep the damaged one
    migrated.quickAddBySpecId('bambu-10101', { count: 1 });
    fs.writeFileSync(userFile, '{"spools": [');
    const recovered = new InventoryDB(legacyDir);
    assert.ok(recovered.getState().spools.length >= 2 && recovered.notice, 'Must recover and tell the user');
    assert.ok(fs.readdirSync(legacyDir).some((f) => f.startsWith('user-data.damaged-')));

    // Sample rolls can be removed without touching real ones
    const before = recovered.getState().spools.length;
    recovered.seedSampleData();
    assert.ok(recovered.getState().spools.length > before);
    assert.equal(recovered.clearSampleData().spools.length, before);
    console.log('   OK: Separation, migration, recovery & sample cleanup passed.');

    console.log('4) Checking self-signed TLS cert generation & CompanionServer HTTPS/WSS flow...');
    const certDir = path.join(tmpRoot, 'tls');
    const cert = ensureSelfSignedCert(certDir, '127.0.0.1');
    assert.ok(cert.key.length > 0 && cert.cert.length > 0);

    const staticDir = path.resolve(process.cwd(), 'dist');
    const events: string[] = [];
    const server = new CompanionServer({
      db: dbReloaded,
      certDir,
      staticDir,
      ocrBinaryPath: path.resolve(process.cwd(), 'dist-electron/bambu-ocr'),
      preferredPort: 19443,
      onEvent: (evt) => events.push(evt.type),
    });

    const status = await server.start('127.0.0.1');
    assert.equal(status.running, true);
    assert.equal(status.protocol, 'https', 'Expected HTTPS server with self-signed TLS');
    assert.ok(status.qrDataUrl.startsWith('data:image/png;base64,'));

    // HTTP 200 on /mobile.html
    const mobileHtmlStatus = await new Promise<number>((resolve, reject) => {
      const req = https.get(`https://127.0.0.1:${status.port}/mobile.html`, { ca: cert.cert }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
    });
    assert.equal(mobileHtmlStatus, 200, `Expected /mobile.html HTTP 200, got ${mobileHtmlStatus}`);

    const endpoint = 'wss://127.0.0.1:' + status.port + '/ws';
    const origin = 'https://127.0.0.1:' + status.port;
    for (const [url, from, token] of [
      [endpoint, origin, 'wrong'],
      [endpoint, 'https://example.invalid', status.token],
      [endpoint + '?token=' + status.token, origin, status.token],
    ]) {
      const badCloseCode = await new Promise<number>((resolve) => {
        const invalid = new WebSocket(url, { origin: from, ca: cert.cert });
        invalid.on('open', () => invalid.send(JSON.stringify({ type: 'authenticate', token })));
        invalid.on('close', (code) => resolve(code));
        invalid.on('error', () => {});
      });
      assert.equal(badCloseCode, 4001, 'An unauthorized WebSocket should be closed');
      assert.equal(server.getStatus().connectedClients, 0);
    }
    const ws = new WebSocket(endpoint, { origin, ca: cert.cert });
    ws.once('open', () => ws.send(JSON.stringify({ type: 'authenticate', token: status.token })));
    const waitForMessage = (predicate: (msg: Record<string, unknown>) => boolean) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS message timeout')), 4000);
        const handler = (data: WebSocket.RawData) => {
          const parsed = JSON.parse(data.toString()) as Record<string, unknown>;
          if (predicate(parsed)) {
            clearTimeout(timer);
            ws.off('message', handler);
            resolve(parsed);
          }
        };
        ws.on('message', handler);
      });

    const connectedMsg = await waitForMessage((m) => m.type === 'connected');
    assert.equal(connectedMsg.type, 'connected');

    // Unbound scan
    const unboundPromise = waitForMessage((m) => m.type === 'scan_result' && m.status === 'unbound');
    ws.send(
      JSON.stringify({
        type: 'scan',
        epoch: dbReloaded.scanEpoch,
        operationId: randomUUID(),
        code: '6975337039999',
        mode: 'add',
      }),
    );
    const unboundRes = await unboundPromise;
    assert.equal(unboundRes.code, '6975337039999');

    // Bind on desktop side and notify phone
    const boundPromise = waitForMessage((m) => m.type === 'scan_result' && m.status === 'bound');
    const bindRes = dbReloaded.bindBarcodeToSpec('6975337039999', 'bambu-10100', { count: 1 });
    server.notifyBarcodeBound('6975337039999', bindRes.spec, 1);
    const boundMsg = await boundPromise;
    assert.equal((boundMsg.spec as { id: string }).id, 'bambu-10100');

    // Subsequent scan should auto-add!
    const addedPromise = waitForMessage((m) => m.type === 'scan_result' && m.status === 'added');
    ws.send(
      JSON.stringify({
        type: 'scan',
        epoch: dbReloaded.scanEpoch,
        operationId: randomUUID(),
        code: '6975337039999',
        mode: 'add',
      }),
    );
    const addedRes = await addedPromise;
    assert.equal(addedRes.totalCount, 2);
    assert.ok(
      typeof addedRes.scanId === 'string' && addedRes.scanId.length > 0,
      'WS scan added should return scanId',
    );
    assert.ok(
      Array.isArray(addedRes.spoolIds) && addedRes.spoolIds.length === 1,
      'WS scan added should return spoolIds',
    );
    const wsAddedSpoolIds = addedRes.spoolIds as string[];

    // Lookup scan
    const lookupPromise = waitForMessage((m) => m.type === 'scan_result' && m.status === 'lookup');
    ws.send(
      JSON.stringify({
        type: 'scan',
        epoch: dbReloaded.scanEpoch,
        operationId: randomUUID(),
        code: '6975337039999',
        mode: 'lookup',
      }),
    );
    const lookupRes = await lookupPromise;
    assert.equal(lookupRes.totalCount, 2);

    ws.close();
    assert.ok(events.includes('scan_unbound'));
    assert.ok(events.includes('scan_added'));
    assert.ok(events.includes('scan_lookup'));
    console.log('   OK: HTTPS/WSS CompanionServer full scan-bind-add-lookup flow passed.');

    console.log('5) Checking real macOS Apple Vision OCR end-to-end over POST /api/ocr...');
    // Swift 首次编译可能超过 HTTPS 空闲超时。生成图片时保持事件循环可用，
    // 让同进程的伴侣服务和客户端都能及时关闭旧连接。
    const runSwift = promisify(execFile);
    const renderLabelPng = async (outPath: string, lines: string[]) => {
      const swiftCode = `
import AppKit
import CoreGraphics
let w = 900, h = 520
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
NSColor.white.setFill()
NSRect(x: 0, y: 0, width: w, height: h).fill()
let font = NSFont.boldSystemFont(ofSize: 42)
let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.black]
let lines = ${JSON.stringify(lines)}
for (i, line) in lines.enumerated() {
  let y = CGFloat(h - 90 - i * 70)
  (line as NSString).draw(at: NSPoint(x: 50, y: y), withAttributes: attrs)
}
NSGraphicsContext.restoreGraphicsState()
let png = rep.representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: ${JSON.stringify(outPath)}))
`;
      await runSwift('swift', ['-e', swiftCode], { timeout: 120_000 });
    };

    const apiRequest = (
      method: 'GET' | 'POST',
      apiPath: string,
      body?: Record<string, unknown>,
      tokenValue: string = status.token,
    ) =>
      new Promise<{ statusCode: number; body: Record<string, unknown> }>((resolve, reject) => {
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        const headers: Record<string, string | number> = { Authorization: 'Bearer ' + tokenValue };
        if (payload !== undefined) {
          headers['x-bambu-epoch'] = dbReloaded.scanEpoch;
          headers['x-operation-id'] = randomUUID();
          headers['Content-Type'] = 'application/json';
          headers['Content-Length'] = Buffer.byteLength(payload);
        }
        const req = https.request(
          `https://127.0.0.1:${status.port}${apiPath}`,
          {
            method,
            ca: cert.cert,
            headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              resolve({
                statusCode: res.statusCode ?? 0,
                body: JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>,
              });
            });
          },
        );
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
      });

    const postOcr = (
      imgPath: string,
      opts: { live?: boolean; skipSpecId?: string; skipScanId?: string; clientId?: string } = {},
    ) => {
      const b64 = fs.readFileSync(imgPath).toString('base64');
      return apiRequest('POST', '/api/ocr', {
        imageBase64: `data:image/png;base64,${b64}`,
        mode: 'add',
        spoolFormat: 'auto',
        ...opts,
      });
    };

    // Catalog endpoint & auth check
    const badCatalog = await apiRequest('GET', '/api/catalog', undefined, 'wrong-token');
    assert.equal(badCatalog.statusCode, 401);
    assert.ok(typeof badCatalog.body.error === 'string' && badCatalog.body.error.length > 0);
    const catalogRes = await apiRequest('GET', '/api/catalog');
    assert.equal(catalogRes.statusCode, 200);
    const catalogBrands = catalogRes.body.brands as Array<{
      id: string;
      name: string;
      shortName: string;
      series: Array<{
        name: string;
        material: string;
        colors: Array<{ id: string; colorName: string; colorHex: string }>;
      }>;
    }>;
    assert.ok(
      Array.isArray(catalogBrands) && catalogBrands.some((b) => b.id === 'esun' && b.series.length > 0),
    );
    assert.ok(catalogBrands.some((b) => b.id === 'bambu-lab' && b.series[0]?.colors[0]?.colorHex));

    const bambuImg = path.join(tmpRoot, 'bambu-label.png');
    await renderLabelPng(bambuImg, [
      'Bambu Lab',
      'PLA Basic',
      'Bambu Green',
      '10501',
      'Filament Refill',
      '1kg',
    ]);
    const bambuOcrRes = await postOcr(bambuImg);
    assert.equal(bambuOcrRes.statusCode, 200);
    assert.equal(
      bambuOcrRes.body.status,
      'added',
      `Expected added for Bambu OCR, got ${JSON.stringify(bambuOcrRes.body)}`,
    );
    assert.equal((bambuOcrRes.body.spec as { id: string }).id, 'bambu-10501');
    assert.equal(bambuOcrRes.body.format, 'refill');
    assert.ok(typeof bambuOcrRes.body.scanId === 'string' && bambuOcrRes.body.scanId.length > 0);
    assert.ok(Array.isArray(bambuOcrRes.body.spoolIds) && bambuOcrRes.body.spoolIds.length === 1);

    // eSUN third-party flow: 1st scan -> draft (no desktop popup for mobile) -> confirm -> 2nd scan auto-adds via memory
    const esunImg = path.join(tmpRoot, 'esun-label.png');
    await renderLabelPng(esunImg, ['eSUN', 'PLA+', 'Sky Blue', '1kg', '205-225C']);
    const esunOcr1 = await postOcr(esunImg);
    assert.equal(esunOcr1.statusCode, 200);
    assert.equal(
      esunOcr1.body.status,
      'third_party_draft',
      `Expected third_party_draft, got ${JSON.stringify(esunOcr1.body)}`,
    );
    assert.ok(typeof esunOcr1.body.scanId === 'string' && esunOcr1.body.scanId.length > 0);
    const draft = esunOcr1.body.draft as {
      specId?: string;
      brandId: string;
      material: string;
      netWeightG: number;
      colorName: string;
      colorNameEn?: string;
      colorHex: string;
      series: string;
    };
    assert.equal(draft.brandId, 'esun');
    assert.equal(draft.material, 'PLA');
    assert.equal(draft.netWeightG, 1000);
    assert.ok(!events.includes('ocr_third_party'), 'Mobile third-party scan must not pop up desktop modal');

    // Desktop recognition still emits ocr_third_party with scanId
    const desktopEsun = await server.processOcrImageFile(esunImg, { source: 'desktop', spoolFormat: 'auto' });
    assert.equal(desktopEsun.status, 'third_party_draft');
    assert.ok(desktopEsun.scanId);
    assert.ok(events.includes('ocr_third_party'), 'Desktop third-party scan should emit ocr_third_party');

    // Confirm mobile draft over POST /api/confirm (must not leak state)
    const confirmRes = await apiRequest('POST', '/api/confirm', {
      scanId: esunOcr1.body.scanId,
      specId: draft.specId,
      brandId: draft.brandId,
      material: draft.material,
      series: draft.series,
      colorName: draft.colorName || '天蓝',
      colorNameEn: draft.colorNameEn,
      colorHex: draft.colorHex,
      netWeightG: draft.netWeightG,
      format: 'spool',
      count: 1,
    });
    assert.equal(confirmRes.statusCode, 200, `Expected confirm 200, got ${JSON.stringify(confirmRes.body)}`);
    assert.equal(confirmRes.body.status, 'added');
    assert.equal(confirmRes.body.matchReason, 'confirmed');
    assert.equal('state' in confirmRes.body, false, '/api/confirm must not leak state');
    assert.ok(Array.isArray(confirmRes.body.spoolIds) && confirmRes.body.spoolIds.length === 1);
    const confirmedSpec = confirmRes.body.spec as { id: string; series: string; colorName: string };
    assert.ok(events.includes('ocr_added'));

    // Duplicate confirm for the same scanId must be rejected
    const dupConfirm = await apiRequest('POST', '/api/confirm', {
      scanId: esunOcr1.body.scanId,
      brandId: draft.brandId,
      material: draft.material,
      series: draft.series,
      colorName: draft.colorName || '天蓝',
      colorHex: draft.colorHex,
      netWeightG: draft.netWeightG,
      format: 'spool',
      count: 1,
    });
    assert.equal(dupConfirm.statusCode, 409);
    assert.ok(typeof dupConfirm.body.error === 'string' && dupConfirm.body.error.length > 0);

    // Re-POST same eSUN label -> auto-adds via labelMemory and increments uses
    const esunOcr2 = await postOcr(esunImg);
    assert.equal(esunOcr2.statusCode, 200);
    assert.equal(
      esunOcr2.body.status,
      'added',
      `Expected memory auto-added, got ${JSON.stringify(esunOcr2.body)}`,
    );
    assert.equal(esunOcr2.body.matchReason, 'memory');
    assert.equal((esunOcr2.body.spec as { id: string }).id, confirmedSpec.id);
    assert.ok(esunOcr2.body.draft, 'Memory auto-add should include draft for edit');
    const esunOcr2SpoolIds = esunOcr2.body.spoolIds as string[];
    assert.equal(esunOcr2SpoolIds.length, 1);
    assert.equal(dbReloaded.getState().labelMemory?.[0]?.uses, 2);

    // POST /api/repeat (+1) & POST /api/undo (including WS-added spool & unauthorized guard)
    const repeatRes = await apiRequest('POST', '/api/repeat', { scanId: esunOcr2.body.scanId });
    assert.equal(repeatRes.statusCode, 200);
    assert.equal(repeatRes.body.status, 'added');
    assert.equal('state' in repeatRes.body, false, '/api/repeat must not leak state');
    const repeatSpoolIds = repeatRes.body.spoolIds as string[];
    assert.equal(repeatSpoolIds.length, 1);
    assert.notEqual(repeatSpoolIds[0], esunOcr2SpoolIds[0]);

    const badRepeat = await apiRequest('POST', '/api/repeat', { scanId: desktopEsun.scanId });
    assert.equal(badRepeat.statusCode, 403);

    const undoRepeat = await apiRequest('POST', '/api/undo', { spoolIds: repeatSpoolIds });
    assert.equal(undoRepeat.statusCode, 200);
    assert.equal(undoRepeat.body.ok, true);
    assert.ok(!dbReloaded.getState().spools.some((s) => s.id === repeatSpoolIds[0]));
    assert.ok(events.includes('state_changed'));

    // Undo WS-added spool succeeds; undo non-session desktop spool is rejected
    const undoWs = await apiRequest('POST', '/api/undo', { spoolIds: wsAddedSpoolIds });
    assert.equal(undoWs.statusCode, 200);
    assert.equal(undoWs.body.ok, true);
    const badUndo = await apiRequest('POST', '/api/undo', { spoolIds: [spoolId] });
    assert.equal(badUndo.statusCode, 403);
    assert.ok(
      dbReloaded.getState().spools.some((s) => s.id === spoolId),
      'Unauthorized undo must not delete stock',
    );

    // Failed replacement must NOT delete existing stock
    const badReplace = await apiRequest('POST', '/api/confirm', {
      scanId: esunOcr2.body.scanId,
      specId: confirmedSpec.id,
      brandId: 'esun',
      material: 'PLA',
      series: 'PLA+ 2.0',
      colorName: '晴空蓝',
      colorHex: draft.colorHex,
      netWeightG: 500,
      format: 'refill',
      count: 0,
      replaceSpoolIds: esunOcr2SpoolIds,
    });
    assert.equal(badReplace.statusCode, 400);
    assert.ok(
      dbReloaded.getState().spools.some((s) => s.id === esunOcr2SpoolIds[0]),
      'Failed replace must not delete spool',
    );

    // Manual correction must NOT be overwritten by stale specId, and repeat inherits netWeightG & format
    const editConfirm = await apiRequest('POST', '/api/confirm', {
      scanId: esunOcr2.body.scanId,
      specId: confirmedSpec.id,
      brandId: 'esun',
      material: 'PLA',
      series: 'PLA+ 2.0',
      colorName: '晴空蓝',
      colorHex: draft.colorHex,
      netWeightG: 500,
      format: 'refill',
      count: 1,
      replaceSpoolIds: esunOcr2SpoolIds,
    });
    assert.equal(
      editConfirm.statusCode,
      200,
      `Expected edit confirm 200, got ${JSON.stringify(editConfirm.body)}`,
    );
    const editedSpec = editConfirm.body.spec as { id: string; series: string; colorName: string };
    assert.equal(editedSpec.series, 'PLA+ 2.0');
    assert.equal(editedSpec.colorName, '晴空蓝');
    assert.notEqual(editedSpec.id, confirmedSpec.id);
    assert.ok(
      !dbReloaded.getState().spools.some((s) => s.id === esunOcr2SpoolIds[0]),
      'Old spool should be replaced',
    );
    const editedSpool = dbReloaded
      .getState()
      .spools.find((s) => s.id === (editConfirm.body.spoolIds as string[])[0]);
    assert.equal(editedSpool?.initialWeightG, 500);
    assert.equal(editedSpool?.format, 'refill');

    const repeatEdited = await apiRequest('POST', '/api/repeat', { scanId: esunOcr2.body.scanId });
    assert.equal(repeatEdited.statusCode, 200);
    const repeatedEditedSpool = dbReloaded
      .getState()
      .spools.find((s) => s.id === (repeatEdited.body.spoolIds as string[])[0]);
    assert.equal(repeatedEditedSpool?.initialWeightG, 500);
    assert.equal(repeatedEditedSpool?.format, 'refill');

    // Live mode: same-box cooldown prevents duplicate stock-in
    const bambuCooldown = await postOcr(bambuImg, { live: true, skipSpecId: 'bambu-10501' });
    assert.equal(bambuCooldown.statusCode, 200);
    assert.equal(bambuCooldown.body.status, 'cooldown_same');

    // Live mode: random non-filament background text returns no_match quietly
    const noiseImg = path.join(tmpRoot, 'noise.png');
    await renderLabelPng(noiseImg, ['Welcome to Desk', 'Coffee Cup 2026']);
    const noiseRes = await postOcr(noiseImg, { live: true });
    assert.equal(noiseRes.statusCode, 200);
    assert.equal(noiseRes.body.status, 'no_match');

    // Live mode: remembered label auto-adds with remembered weight/format and respects skipScanId cooldown
    const esunLive = await postOcr(esunImg, { live: true });
    assert.equal(esunLive.statusCode, 200);
    assert.equal(esunLive.body.status, 'added');
    assert.equal((esunLive.body.spec as { id: string }).id, editedSpec.id);
    const esunLiveSpool = dbReloaded
      .getState()
      .spools.find((s) => s.id === (esunLive.body.spoolIds as string[])[0]);
    assert.equal(esunLiveSpool?.initialWeightG, 500);
    assert.equal(esunLiveSpool?.format, 'refill');
    const esunCooldown = await postOcr(esunImg, { live: true, skipScanId: esunLive.body.scanId as string });
    assert.equal(esunCooldown.statusCode, 200);
    assert.equal(esunCooldown.body.status, 'cooldown_same');

    // Same brand/color with a different printed weight (0.75kg) must use 750g rather than reusing 500g from the 1kg memory
    const esun750Img = path.join(tmpRoot, 'esun-label-750g.png');
    await renderLabelPng(esun750Img, ['eSUN', 'PLA+', 'Sky Blue', '0.75kg', '205-225C']);
    const esun750 = await postOcr(esun750Img);
    assert.equal(esun750.statusCode, 200);
    if (esun750.body.status === 'added') {
      const esun750Spool = dbReloaded
        .getState()
        .spools.find((s) => s.id === (esun750.body.spoolIds as string[])[0]);
      assert.equal(esun750Spool?.initialWeightG, 750);
    } else {
      assert.equal(esun750.body.status, 'third_party_draft');
      assert.equal((esun750.body.draft as { netWeightG?: number })?.netWeightG, 750);
    }

    await server.stop();
    console.log('   OK: Real Apple Vision OCR (live cooldown + noise filter + Bambu + eSUN) passed!');

    await runLabelSmoke();
    await runParameterSmoke();

    console.log('6) Checking Bambu LAN TLS MQTT AMS sync & RFID tray_uuid tracking...');
    const encodeVarInt = (len: number) => {
      const out: number[] = [];
      let x = len;
      do {
        let b = x % 128;
        x = Math.floor(x / 128);
        if (x > 0) b |= 0x80;
        out.push(b);
      } while (x > 0);
      return Buffer.from(out);
    };
    const buildMqttPublish = (topic: string, bodyJson: string) => {
      const tb = Buffer.from(topic, 'utf-8');
      const tl = Buffer.alloc(2);
      tl.writeUInt16BE(tb.length, 0);
      const mb = Buffer.from(bodyJson, 'utf-8');
      const body = Buffer.concat([tl, tb, mb]);
      return Buffer.concat([Buffer.from([0x30]), encodeVarInt(body.length), body]);
    };

    const serial = 'MOCKP1S0123';
    const uuid1 = 'AAAA1111BBBB2222CCCC3333DDDD4444';
    const uuid2 = 'EEEE5555FFFF6666GGGG7777HHHH8888';
    let brokerClient: tls.TLSSocket | null = null;
    let sawSubscribe = false;
    let sawPushAll = false;

    const broker = tls.createServer({ key: cert.key, cert: cert.cert }, (sock) => {
      brokerClient = sock;
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const type = buf[0] >> 4;
          let mult = 1;
          let len = 0;
          let idx = 1;
          let b: number;
          do {
            if (idx >= buf.length) return;
            b = buf[idx++];
            len += (b & 0x7f) * mult;
            mult *= 128;
          } while ((b & 0x80) !== 0);
          if (buf.length < idx + len) return;
          const payload = buf.subarray(idx, idx + len);
          buf = buf.subarray(idx + len);

          if (type === 1) {
            // CONNECT -> CONNACK accepted
            sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
          } else if (type === 8) {
            // SUBSCRIBE -> SUBACK
            sawSubscribe = true;
            const pid = payload.readUInt16BE(0);
            sock.write(Buffer.from([0x90, 0x03, pid >> 8, pid & 0xff, 0x00]));
          } else if (type === 3) {
            const text = payload.toString('utf-8');
            if (text.includes('pushall')) sawPushAll = true;
          } else if (type === 12) {
            sock.write(Buffer.from([0xd0, 0x00])); // PINGRESP
          }
        }
      });
    });

    await new Promise<void>((resolve) => broker.listen(0, '127.0.0.1', resolve));
    const brokerPort = (broker.address() as { port: number }).port;

    checkPrinterIdentity(path.join(tmpRoot, 'same-name'));
    const dbAms = new InventoryDB(path.join(tmpRoot, 'ams-db'));
    const printer = new BambuPrinterService({
      db: dbAms,
      port: brokerPort,
      loopbackCa: cert.cert,
      onEvent: () => {},
    });

    const pStatus = await printer.connect(
      {
        ip: '127.0.0.1',
        serial,
        accessCode: '12345678',
        autoConnect: false,
        autoSyncToInventory: false,
        autoCreateMissing: true,
      },
      brokerPort,
    );
    assert.equal(pStatus.connectionState, 'connected');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(sawSubscribe, true, 'Should subscribe to device report topic');
    assert.equal(sawPushAll, true, 'Should publish pushall command');

    const pushReport = async (amsPayload: Record<string, unknown>) => {
      brokerClient!.write(buildMqttPublish(`device/${serial}/report`, JSON.stringify({ print: amsPayload })));
      await new Promise((r) => setTimeout(r, 60));
    };

    // 1) Initial 2 loaded spools
    await pushReport({
      gcode_state: 'IDLE',
      ams: {
        tray_now: '0',
        ams: [
          {
            id: '0',
            humidity: '4',
            humidity_raw: '28',
            temp: '24.5',
            tray: [
              {
                id: '0',
                tray_type: 'PLA',
                tray_sub_brands: 'PLA Basic',
                tray_color: '00AE42FF',
                tray_info_idx: 'GFA00',
                tray_uuid: uuid1,
                remain: 64,
                tray_weight: '1000',
              },
              {
                id: '1',
                tray_type: 'PETG',
                tray_sub_brands: 'PETG Basic',
                tray_color: '000000FF',
                tray_info_idx: 'GFG00',
                tray_uuid: uuid2,
                remain: 82,
                tray_weight: '1000',
              },
              { id: '2' },
              { id: '3' },
            ],
          },
        ],
      },
    });
    const sync1 = printer.syncToInventory();
    assert.equal(sync1.ok, true);
    assert.equal(sync1.summary?.createdCount, 2);
    const spool1 = dbAms.findSpoolByTrayUuid(uuid1);
    const spool2 = dbAms.findSpoolByTrayUuid(uuid2);
    assert.ok(spool1 && spool2);
    assert.equal(spool1.specId, 'bambu-10501');
    assert.equal(spool1.remainingG, 640);
    assert.equal(spool1.location, 'AMS 槽位 1');
    assert.equal(spool2.specId, 'bambu-30105');
    assert.equal(spool2.remainingG, 820);

    // 2) Unload spool 1, spool 2 drops to 55%
    await pushReport({
      ams: {
        ams: [
          {
            id: '0',
            humidity: '4',
            tray: [
              { id: '0' },
              {
                id: '1',
                tray_type: 'PETG',
                tray_sub_brands: 'PETG Basic',
                tray_color: '000000FF',
                tray_info_idx: 'GFG00',
                tray_uuid: uuid2,
                remain: 55,
                tray_weight: '1000',
              },
              { id: '2' },
              { id: '3' },
            ],
          },
        ],
      },
    });
    const sync2 = printer.syncToInventory();
    assert.equal(sync2.summary?.unloadedCount, 1);
    assert.equal(sync2.summary?.updatedCount, 1);
    const spool1AfterUnload = dbAms.findSpoolByTrayUuid(uuid1);
    assert.equal(spool1AfterUnload?.status, 'opened');
    assert.equal(
      spool1AfterUnload?.remainingG,
      640,
      'Last synced remaining weight must be preserved on unload',
    );
    assert.equal(dbAms.findSpoolByTrayUuid(uuid2)?.remainingG, 550);

    // 3) Re-insert spool 1 into Slot 3 -> matches exact same spool via RFID UUID!
    await pushReport({
      ams: {
        ams: [
          {
            id: '0',
            humidity: '4',
            tray: [
              { id: '0' },
              {
                id: '1',
                tray_type: 'PETG',
                tray_sub_brands: 'PETG Basic',
                tray_color: '000000FF',
                tray_info_idx: 'GFG00',
                tray_uuid: uuid2,
                remain: 55,
                tray_weight: '1000',
              },
              {
                id: '2',
                tray_type: 'PLA',
                tray_sub_brands: 'PLA Basic',
                tray_color: '00AE42FF',
                tray_info_idx: 'GFA00',
                tray_uuid: uuid1,
                remain: 60,
                tray_weight: '1000',
              },
              { id: '3' },
            ],
          },
        ],
      },
    });
    const sync3 = printer.syncToInventory();
    assert.equal(sync3.summary?.createdCount, 0, 'Must reuse existing spool by tray_uuid');
    assert.equal(dbAms.getState().spools.length, 2);
    const spool1Reinserted = dbAms.findSpoolByTrayUuid(uuid1);
    assert.equal(spool1Reinserted?.status, 'in_ams');
    assert.equal(spool1Reinserted?.location, 'AMS 槽位 3');
    assert.equal(spool1Reinserted?.remainingG, 600);

    // 4) Non-RFID Generic PLA Black in Slot 4 must NOT falsely match or create a Bambu official spool
    const customBlackBrand = dbAms.addBrand({ name: '三绿测试', shortName: '三绿', defaultSpoolTareG: 180 });
    const customBlackSpec = dbAms.addSpec({
      brandId: customBlackBrand.brand.id,
      material: 'PLA',
      series: 'PLA+',
      colorName: '黑色',
      colorHex: '#0A0A0A',
    });
    const customBlackSpoolRes = dbAms.quickAddBySpecId(customBlackSpec.spec.id, { count: 1 });
    const customBlackSpoolId = customBlackSpoolRes.spools[0].id;
    dbAms.updateSpool(customBlackSpoolId, { remainingG: 480, status: 'opened' });

    // First test unmatched Generic PETG Black (no custom PETG spec) -> skipped, NO official Bambu created
    await pushReport({
      ams: {
        ams: [
          {
            id: '0',
            humidity: '4',
            tray: [
              { id: '0' },
              {
                id: '1',
                tray_type: 'PETG',
                tray_sub_brands: 'PETG Basic',
                tray_color: '000000FF',
                tray_info_idx: 'GFG00',
                tray_uuid: uuid2,
                remain: 55,
                tray_weight: '1000',
              },
              {
                id: '2',
                tray_type: 'PLA',
                tray_sub_brands: 'PLA Basic',
                tray_color: '00AE42FF',
                tray_info_idx: 'GFA00',
                tray_uuid: uuid1,
                remain: 60,
                tray_weight: '1000',
              },
              {
                id: '3',
                tray_type: 'PETG',
                tray_sub_brands: 'Generic PETG',
                tray_color: '000000FF',
                tray_info_idx: 'GFG99',
                tray_uuid: '00000000000000000000000000000000',
                remain: -1,
                tray_weight: '1000',
              },
            ],
          },
        ],
      },
    });
    const sync4 = printer.syncToInventory();
    assert.equal(sync4.summary?.skippedCount, 1, 'Generic non-RFID PETG must NOT falsely match Bambu PETG');
    assert.equal(sync4.summary?.createdCount, 0);
    assert.equal(dbAms.getState().spools.length, 3);

    // Manually assign custom third-party spool to Slot 4 -> subsequent sync preserves it!
    dbAms.assignSpoolToAmsSlot(customBlackSpoolId, 'AMS 槽位 4');
    const sync5 = printer.syncToInventory();
    assert.equal(sync5.summary?.updatedCount, 0);
    const afterManual = dbAms.getState().spools.find((s) => s.id === customBlackSpoolId);
    assert.equal(afterManual?.status, 'in_ams');
    assert.equal(afterManual?.location, 'AMS 槽位 4');
    assert.equal(afterManual?.remainingG, 480);

    // Empty Slot 4 -> manual third-party spool returns to opened and retains 480g
    await pushReport({
      ams: {
        ams: [
          {
            id: '0',
            humidity: '4',
            tray: [
              { id: '0' },
              {
                id: '1',
                tray_type: 'PETG',
                tray_sub_brands: 'PETG Basic',
                tray_color: '000000FF',
                tray_info_idx: 'GFG00',
                tray_uuid: uuid2,
                remain: 55,
                tray_weight: '1000',
              },
              {
                id: '2',
                tray_type: 'PLA',
                tray_sub_brands: 'PLA Basic',
                tray_color: '00AE42FF',
                tray_info_idx: 'GFA00',
                tray_uuid: uuid1,
                remain: 60,
                tray_weight: '1000',
              },
              { id: '3' },
            ],
          },
        ],
      },
    });
    printer.syncToInventory();
    const afterUnloadManual = dbAms.getState().spools.find((s) => s.id === customBlackSpoolId);
    assert.equal(afterUnloadManual?.status, 'opened');
    assert.equal(afterUnloadManual?.remainingG, 480);

    // Auto sync must still land while the printer keeps pushing full AMS reports (P2S: ~1/s)
    const uuidSwap = '9999AAAA8888BBBB7777CCCC6666DDDD';
    await printer.connect(
      {
        ip: '127.0.0.1',
        serial,
        accessCode: '12345678',
        autoConnect: false,
        autoSyncToInventory: true,
        autoCreateMissing: true,
      },
      brokerPort,
    );
    const swapped = {
      ams: {
        ams: [
          {
            id: '0',
            humidity: '4',
            tray: [
              { id: '0' },
              {
                id: '1',
                tray_type: 'PLA',
                tray_sub_brands: 'PLA Matte',
                tray_color: '000000FF',
                tray_info_idx: 'GFA01',
                tray_uuid: uuidSwap,
                remain: 23,
                tray_weight: '1000',
              },
              { id: '2' },
              { id: '3' },
            ],
          },
        ],
      },
    };
    await pushReport(swapped);
    const swappedTray = printer.getStatus().amsUnits[0].trays[1];
    assert.equal(
      swappedTray.matchedSpecId,
      'bambu-11101',
      'Swapped tray must not display the previous spool',
    );
    assert.equal(swappedTray.matchedSpoolId, undefined);
    for (let i = 0; i < 8; i++) {
      await pushReport(swapped);
      await new Promise((r) => setTimeout(r, 240));
    }
    assert.equal(
      dbAms.findSpoolByTrayUuid(uuidSwap)?.remainingG,
      230,
      'Auto sync must not be starved by frequent reports',
    );
    assert.equal(dbAms.findSpoolByTrayUuid(uuid2)?.status, 'opened');

    // Third-party catalogue: same-named series must not hijack Bambu trays; generic trays only match stocked rolls
    const dbThird = new InventoryDB(path.join(tmpRoot, 'ams-third-db'));
    const tray3 = (o: Record<string, unknown>) => ({
      trayInfoIdx: '',
      traySubBrands: '',
      trayType: 'PLA',
      trayColorHex: '#000000',
      ...o,
    });
    assert.equal(
      dbThird.matchAmsTrayToSpec(tray3({ traySubBrands: 'PLA Matte', hasValidUuid: true }))?.brandId,
      'bambu-lab',
    );
    assert.equal(dbThird.matchAmsTrayToSpec(tray3({ trayInfoIdx: 'GFL99' })), undefined);
    dbThird.quickAddBySpecId('sunlu-PLA+-黑色', { count: 1 });
    assert.equal(dbThird.matchAmsTrayToSpec(tray3({ trayInfoIdx: 'GFL99' }))?.id, 'sunlu-PLA+-黑色');

    const anotherBlack = dbThird.addSpec({
      brandId: 'esun',
      material: 'PLA',
      series: 'PLA',
      colorName: '黑',
      colorHex: '#000000',
    }).spec;
    dbThird.quickAddBySpecId(anotherBlack.id);
    assert.equal(
      dbThird.matchAmsTrayToSpec(tray3({ trayInfoIdx: 'GFL99' })),
      undefined,
      'Conflicting brands need explicit binding',
    );

    // A used RFID roll must not consume an unopened roll of the same color; a full one should
    const dbUsed = new InventoryDB(path.join(tmpRoot, 'ams-used-db'));
    const shelfId = dbUsed.quickAddBySpecId('bambu-11101', { count: 1 }).spools[0].id;
    const matteTray = (trayUuid: string, remainPct: number) => ({
      amsId: 0,
      trayId: 0,
      slotLabel: 'AMS 槽位 1',
      trayType: 'PLA',
      traySubBrands: 'PLA Matte',
      trayColorHex: '#000000',
      trayUuid,
      hasValidUuid: true,
      trayInfoIdx: 'GFA01',
      remainPct,
      weightG: 1000,
      isActive: false,
    });
    const usedSync = dbUsed.syncAmsTrays([matteTray(uuid1, 40)], { autoCreateMissing: true });
    assert.equal(usedSync.summary.createdCount, 1);
    assert.equal(dbUsed.findSpoolByTrayUuid(uuid1)?.remainingG, 400);
    assert.equal(dbUsed.getState().spools.find((s) => s.id === shelfId)?.status, 'unopened');
    const freshSync = dbUsed.syncAmsTrays([matteTray(uuid2, 100)], { autoCreateMissing: true });
    assert.equal(freshSync.summary.createdCount, 0);
    assert.equal(dbUsed.findSpoolByTrayUuid(uuid2)?.id, shelfId);
    assert.equal(dbUsed.findSpoolByTrayUuid(uuid1)?.status, 'opened');

    printer.disconnect();
    await new Promise<void>((resolve) => broker.close(() => resolve()));
    console.log('   OK: TLS MQTT AMS sync, non-RFID guard, manual slot binding & RFID tracking passed!');

    console.log('7) Checking .3mf multicolor parse, 3D mesh extraction, color remap & export round-trip...');
    // 7a) Bambu Studio project .3mf with sub-object p:path, model_settings.config, and paint_color
    const bambu3mfSrc = path.join(tmpRoot, 'dog-bambu-src');
    addModelManifests(bambu3mfSrc);
    fs.mkdirSync(path.join(bambu3mfSrc, 'Metadata'), { recursive: true });
    fs.mkdirSync(path.join(bambu3mfSrc, '3D', 'Objects'), { recursive: true });
    fs.writeFileSync(
      path.join(bambu3mfSrc, 'Metadata', 'project_settings.config'),
      JSON.stringify({
        filament_colour: ['#C89B6E', '#222222', '#E63946'],
        filament_type: ['PLA', 'PLA', 'PLA'],
      }),
    );
    fs.writeFileSync(
      path.join(bambu3mfSrc, 'Metadata', 'slice_info.config'),
      `<config><plate><filament id="1" type="PLA" color="#C89B6E" used_g="42.5" /><filament id="2" type="PLA" color="#222222" used_g="11.2" /><filament id="3" type="PLA" color="#E63946" used_g="5.8" /></plate></config>`,
    );
    fs.writeFileSync(
      path.join(bambu3mfSrc, 'Metadata', 'model_settings.config'),
      `<config><object id="1"><metadata key="extruder" value="1"/><part id="2"><metadata key="extruder" value="2"/></part></object></config>`,
    );
    fs.writeFileSync(
      path.join(bambu3mfSrc, '3D', 'Objects', 'body.model'),
      `<model><resources><object id="2"><mesh><vertices>` +
        `<vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/>` +
        `<vertex x="10" y="10" z="0"/><vertex x="0" y="0" z="10"/>` +
        `</vertices><triangles>` +
        `<triangle v1="0" v2="1" v3="2"/>` + // unpainted -> inherits part extruder 2 (slot 1)
        `<triangle v1="0" v2="2" v3="4" paint_color="4"/>` + // leaf ext 1 (slot 0)
        `<triangle v1="0" v2="4" v3="1" paint_color="0C"/>` + // leaf ext 3 (slot 2)
        `<triangle v1="1" v2="3" v3="2" paint_color="481"/>` + // 1-side split into ext 1 (slot 0) + ext 2 (slot 1)
        `</triangles></mesh></object></resources></model>`,
    );
    fs.writeFileSync(
      path.join(bambu3mfSrc, '3D', '3dmodel.model'),
      `<model><resources><object id="1"><components><component p:path="/3D/Objects/body.model" objectid="2"/></components></object></resources><build><item objectid="1"/></build></model>`,
    );
    const bambu3mfPath = path.join(tmpRoot, 'dog-bambu.3mf');
    execFileSync('/usr/bin/zip', ['-q', '-r', bambu3mfPath, '.'], { cwd: bambu3mfSrc });

    const parsedBambu3mf = await parseThreeMfFile(bambu3mfPath);
    assert.equal(parsedBambu3mf.formatKind, 'bambu_project');
    assert.equal(parsedBambu3mf.slots.length, 3);
    assert.equal(parsedBambu3mf.slots[0].colorHex, '#C89B6E');
    assert.equal(parsedBambu3mf.slots[0].usedG, 42.5);
    assert.ok(parsedBambu3mf.preview, 'Expected 3D preview data for Bambu .3mf');
    assert.equal(parsedBambu3mf.preview.triangleCount, 5, 'Expected 4 raw tris with 1 split -> 5 tris');
    assert.deepEqual(
      parsedBambu3mf.preview.buckets.map((b) => b.slotIndex),
      [0, 1, 2],
    );
    assert.equal(parsedBambu3mf.preview.buckets[0].positions.length, 2 * 9); // leaf '4' + half of '481'
    assert.equal(parsedBambu3mf.preview.buckets[1].positions.length, 2 * 9); // unpainted + half of '481'
    assert.equal(parsedBambu3mf.preview.buckets[2].positions.length, 1 * 9); // leaf '0C'
    assert.deepEqual(parsedBambu3mf.preview.boundingBox.min, [0, 0, 0]);
    assert.deepEqual(parsedBambu3mf.preview.boundingBox.max, [10, 10, 10]);

    const bambu3mfOut = path.join(tmpRoot, 'dog-bambu-remapped.3mf');
    await exportRemappedThreeMf(bambu3mfPath, bambu3mfOut, [
      { slotId: 'proj-0', slotIndex: 0, originalHex: '#C89B6E', newHex: '#AE835B' },
      { slotId: 'proj-1', slotIndex: 1, originalHex: '#222222', newHex: '#1F2022' },
      { slotId: 'proj-2', slotIndex: 2, originalHex: '#E63946', newHex: '#C12E1F' },
    ]);
    const reparsedBambu3mf = await parseThreeMfFile(bambu3mfOut);
    assert.deepEqual(
      reparsedBambu3mf.slots.map((s) => s.colorHex),
      ['#AE835B', '#1F2022', '#C12E1F'],
    );

    // 7b) Standard AI-generated .3mf with basematerials, real mesh & build transform
    const std3mfSrc = path.join(tmpRoot, 'dog-ai-src');
    addModelManifests(std3mfSrc);
    fs.mkdirSync(path.join(std3mfSrc, '3D'), { recursive: true });
    fs.writeFileSync(
      path.join(std3mfSrc, '3D', '3dmodel.model'),
      `<model><resources>` +
        `<basematerials id="1"><base name="Body" displaycolor="#C89B6EFF"/><base name="Nose" displaycolor="#222222FF"/></basematerials>` +
        `<object id="1"><mesh><vertices>` +
        `<vertex x="0" y="0" z="0"/><vertex x="5" y="0" z="0"/><vertex x="0" y="5" z="0"/><vertex x="0" y="0" z="5"/>` +
        `</vertices><triangles>` +
        `<triangle v1="0" v2="1" v3="2" pid="1" p1="0"/>` +
        `<triangle v1="0" v2="2" v3="3" pid="1" p1="1"/>` +
        `</triangles></mesh></object>` +
        `</resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 30"/></build></model>`,
    );
    const std3mfPath = path.join(tmpRoot, 'dog-ai.3mf');
    execFileSync('/usr/bin/zip', ['-q', '-r', std3mfPath, '.'], { cwd: std3mfSrc });

    const parsedStd3mf = await parseThreeMfFile(std3mfPath);
    assert.equal(parsedStd3mf.formatKind, 'standard_3mf');
    assert.equal(parsedStd3mf.slots.length, 2);
    assert.equal(parsedStd3mf.slots[0].label, 'Body');
    assert.ok(parsedStd3mf.preview, 'Expected 3D preview data for standard .3mf');
    assert.equal(parsedStd3mf.preview.triangleCount, 2);
    assert.deepEqual(
      parsedStd3mf.preview.buckets.map((b) => b.slotIndex),
      [0, 1],
    );
    assert.deepEqual(parsedStd3mf.preview.boundingBox.min, [10, 20, 30]);
    assert.deepEqual(parsedStd3mf.preview.boundingBox.max, [15, 25, 35]);

    const std3mfOut = path.join(tmpRoot, 'dog-ai-remapped.3mf');
    await exportRemappedThreeMf(std3mfPath, std3mfOut, [
      { slotId: 'std-0', originalHex: '#C89B6E', rawColors: ['#C89B6E'], newHex: '#AE835B' },
      { slotId: 'std-1', originalHex: '#222222', rawColors: ['#222222'], newHex: '#000000' },
    ]);
    const reparsedStd3mf = await parseThreeMfFile(std3mfOut);
    assert.deepEqual(
      reparsedStd3mf.slots.map((s) => s.colorHex),
      ['#AE835B', '#000000'],
    );
    console.log(
      '   OK: .3mf Bambu project & AI standard model 3D mesh/paint_color/remap/export round-trip passed!',
    );

    console.log('8) Checking FTPS print-finish third-party deduction & standalone sync daemon handoff...');
    // 8a) Mock Implicit FTPS server serving /cache/dog-test.3mf
    const ftps3mfSrc = path.join(tmpRoot, 'ftps-dog-src');
    fs.mkdirSync(path.join(ftps3mfSrc, 'Metadata'), { recursive: true });
    fs.writeFileSync(
      path.join(ftps3mfSrc, 'Metadata', 'slice_info.config'),
      `<config><plate><filament id="1" type="PLA" used_g="35.6" /><filament id="2" type="PLA" used_g="12.4" /></plate></config>`,
    );
    const ftps3mfPath = path.join(tmpRoot, 'dog-test.3mf');
    execFileSync('/usr/bin/zip', ['-q', '-r', ftps3mfPath, '.'], { cwd: ftps3mfSrc });
    const ftps3mfBuf = fs.readFileSync(ftps3mfPath);

    const ftpsServer = tls.createServer({ key: cert.key, cert: cert.cert }, (ctrl) => {
      let dataServer: tls.Server | null = null;
      let dataSockPromise: Promise<tls.TLSSocket> | null = null;
      let lineBuf = '';

      ctrl.write('220 Mock FTPS Ready\r\n');
      ctrl.on('data', (chunk: Buffer) => {
        lineBuf += chunk.toString('utf-8');
        let idx: number;
        while ((idx = lineBuf.indexOf('\n')) !== -1) {
          const line = lineBuf.slice(0, idx).replace(/\r$/, '');
          lineBuf = lineBuf.slice(idx + 1);
          const upper = line.toUpperCase();
          if (upper.startsWith('USER ')) {
            ctrl.write('331 Password required\r\n');
          } else if (upper.startsWith('PASS ')) {
            ctrl.write('230 Login OK\r\n');
          } else if (upper.startsWith('PBSZ ') || upper.startsWith('PROT ') || upper.startsWith('TYPE ')) {
            ctrl.write('200 OK\r\n');
          } else if (upper === 'PASV') {
            dataSockPromise = new Promise<tls.TLSSocket>((resolve) => {
              dataServer = tls.createServer({ key: cert.key, cert: cert.cert }, (ds) => {
                resolve(ds);
              });
              dataServer.listen(0, '127.0.0.1', () => {
                const port = (dataServer!.address() as { port: number }).port;
                const p1 = Math.floor(port / 256);
                const p2 = port % 256;
                ctrl.write(`227 Entering Passive Mode (127,0,0,1,${p1},${p2})\r\n`);
              });
            });
          } else if (upper.startsWith('RETR ')) {
            const target = line.slice(5).trim();
            if (target === '/cache/dog-test.3mf' && dataSockPromise) {
              ctrl.write('150 Opening BINARY mode data connection\r\n');
              void dataSockPromise.then((ds) => {
                ds.end(ftps3mfBuf, () => {
                  ctrl.write('226 Transfer complete\r\n');
                  dataServer?.close();
                  dataServer = null;
                });
              });
            } else {
              ctrl.write('550 File not found\r\n');
              dataServer?.close();
              dataServer = null;
            }
          } else if (upper.startsWith('NLST')) {
            ctrl.write('550 Empty\r\n');
            dataServer?.close();
            dataServer = null;
          } else if (upper === 'QUIT') {
            ctrl.write('221 Bye\r\n');
            ctrl.end();
          } else {
            ctrl.write('502 Not implemented\r\n');
          }
        }
      });
    });
    await new Promise<void>((resolve) => ftpsServer.listen(0, '127.0.0.1', resolve));
    const ftpsPort = (ftpsServer.address() as { port: number }).port;

    const subscribers = new Map<string, tls.TLSSocket>();
    let broker2Client: tls.TLSSocket | null = null;
    const broker2 = tls.createServer({ key: cert.key, cert: cert.cert }, (sock) => {
      broker2Client = sock;
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const type = buf[0] >> 4;
          let mult = 1;
          let len = 0;
          let i = 1;
          let b: number;
          do {
            if (i >= buf.length) return;
            b = buf[i++];
            len += (b & 0x7f) * mult;
            mult *= 128;
          } while ((b & 0x80) !== 0);
          if (buf.length < i + len) return;
          const payload = buf.subarray(i, i + len);
          buf = buf.subarray(i + len);
          if (type === 1) sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
          else if (type === 8) {
            const pid = payload.readUInt16BE(0);
            const topic = payload.subarray(4, 4 + payload.readUInt16BE(2)).toString();
            subscribers.set(topic, sock);
            sock.write(Buffer.from([0x90, 0x03, pid >> 8, pid & 0xff, 0x00]));
          } else if (type === 12) sock.write(Buffer.from([0xd0, 0x00]));
        }
      });
    });
    await new Promise<void>((resolve) => broker2.listen(0, '127.0.0.1', resolve));
    const broker2Port = (broker2.address() as { port: number }).port;

    const dbDed = new InventoryDB(path.join(tmpRoot, 'deduct-db'));
    const customSpec = dbDed.addSpec({
      brandId: 'esun',
      material: 'PLA',
      series: 'PLA+',
      colorName: '曜石黑',
      colorHex: '#1A1A1A',
      netWeightG: 1000,
    }).spec;
    dbDed.addSpool({
      specId: customSpec.id,
      status: 'in_ams',
      remainingG: 500,
      initialWeightG: 1000,
      location: 'AMS 槽位 2',
    });
    const customSpoolId = dbDed.getState().spools[0].id;
    dbDed.addSpool({
      specId: 'bambu-10501',
      status: 'in_ams',
      remainingG: 800,
      initialWeightG: 1000,
      location: 'AMS 槽位 1',
    });
    const rfidSpoolId = dbDed.getState().spools.find((s) => s.specId === 'bambu-10501')!.id;
    dbDed.updateSpool(rfidSpoolId, { trayUuid: uuid1 });

    const dedLogs: string[] = [];
    const printerDed = new BambuPrinterService({
      db: dbDed,
      port: broker2Port,
      loopbackCa: cert.cert,
      ftpsPort,
      onLog: (lvl, msg) => dedLogs.push(`[${lvl}] ${msg}`),
      onEvent: () => {},
    });
    await printerDed.connect(
      {
        ip: '127.0.0.1',
        serial,
        accessCode: '12345678',
        autoConnect: false,
        autoSyncToInventory: false,
        autoCreateMissing: false,
        autoDeductThirdPartyOnFinish: true,
      },
      broker2Port,
    );
    await new Promise((r) => setTimeout(r, 80));

    const push2 = async (amsPayload: Record<string, unknown>, waitMs = 80) => {
      broker2Client!.write(
        buildMqttPublish(`device/${serial}/report`, JSON.stringify({ print: amsPayload })),
      );
      await new Promise((r) => setTimeout(r, waitMs));
    };

    // Start print with ams_mapping: slicer filament 1 -> physical slot 2 (idx 1), filament 2 -> physical slot 1 (idx 0)
    await push2({
      gcode_state: 'RUNNING',
      subtask_name: 'dog-test',
      task_id: 'job-999',
      ams_mapping: [1, 0],
      ams: {
        ams: [
          {
            id: '0',
            humidity: '4',
            tray: [
              {
                id: '0',
                tray_type: 'PLA',
                tray_sub_brands: 'PLA Basic',
                tray_color: '00AE42FF',
                tray_info_idx: 'GFA00',
                tray_uuid: uuid1,
                remain: 80,
                tray_weight: '1000',
              },
              {
                id: '1',
                tray_type: 'PLA',
                tray_sub_brands: 'Generic PLA',
                tray_color: '1A1A1AFF',
                tray_info_idx: 'GFL99',
                tray_uuid: '00000000000000000000000000000000',
                remain: -1,
                tray_weight: '1000',
              },
            ],
          },
        ],
      },
    });
    // Finish print -> triggers FTPS slice_info read and third-party deduction
    await push2({ gcode_state: 'FINISH', subtask_name: 'dog-test', task_id: 'job-999' }, 350);

    const afterDedState = dbDed.getState();
    const afterCustom = afterDedState.spools.find((s) => s.id === customSpoolId);
    const afterRfid = afterDedState.spools.find((s) => s.id === rfidSpoolId);
    assert.equal(
      afterCustom?.remainingG,
      464,
      `Expected 500 - round(35.6) = 464g, got ${afterCustom?.remainingG}; logs=${JSON.stringify(dedLogs)}`,
    );
    assert.equal(afterRfid?.remainingG, 800, 'Official RFID spool must NOT be double-deducted by FTPS');
    assert.equal(afterDedState.printDeductions?.length, 1);
    assert.equal(afterDedState.printDeductions?.[0].jobKey, 'job-999');

    // Duplicate FINISH event with same jobKey must NOT double-deduct
    await push2({ gcode_state: 'RUNNING', subtask_name: 'dog-test', task_id: 'job-999' }, 60);
    await push2({ gcode_state: 'FINISH', subtask_name: 'dog-test', task_id: 'job-999' }, 200);
    assert.equal(dbDed.getState().spools.find((s) => s.id === customSpoolId)?.remainingG, 464);

    // 仅在本地模拟的专用服务上回放打印事件，绝不向真实设备下发任务。
    const extra = dbDed.quickAddBySpecId(customSpec.id).spools[0];
    const extLoc = '外挂料架 · 1号机';
    dbDed.moveSpool({ spoolId: extra.id, location: extLoc, updatedAt: extra.updatedAt });
    const currentExt = () => dbDed.getState().spools.find((s) => s.id === extra.id)!;
    const extJob = {
      gcode_state: 'RUNNING',
      subtask_name: 'dog-test',
      task_id: 'feed-test',
      ams_mapping: [254, 0],
      vt_tray: { tray_type: 'PLA', tray_color: '101010FF', remain: 1 },
      ams: { tray_now: '254' },
    };
    await push2(extJob);
    assert.equal(printerDed.getStatus().externalTray?.matchedSpoolId, extra.id);
    assert.equal(printerDed.getStatus().externalTray?.isActive, true);
    await push2({ ams: { tray_now: '0' } });
    assert.equal(printerDed.getStatus().externalTray?.isActive, false);
    await push2({ gcode_state: 'FINISH' }, 450);
    assert.equal(currentExt().remainingG, 964);
    assert.equal(dbDed.getState().printDeductions?.[0].items[0].slotLabel, extLoc);
    await push2(extJob);
    await push2({ gcode_state: 'FINISH' }, 250);
    assert.equal(currentExt().remainingG, 964);
    for (const [task_id, patch] of Object.entries({
      'no-feed': { ams: { tray_now: '0' } },
      'no-slot': { ams_mapping: [] },
      'wrong-route': { ams_mapping: [1, 0] },
      'ams-only': { ams_mapping: [0, 0], ams: { tray_now: '0' } },
      multiple: { ams_mapping: [254, 254] },
      swap: {},
      failed: {},
    })) {
      await push2({ ...extJob, task_id, ...patch });
      if (task_id === 'swap') {
        dbDed.moveSpool({ spoolId: extra.id, updatedAt: currentExt().updatedAt, location: '未分配' });
        dbDed.moveSpool({ spoolId: extra.id, updatedAt: currentExt().updatedAt, location: extLoc });
      }
      await push2({ gcode_state: task_id === 'failed' ? 'FAILED' : 'FINISH' }, 350);
      assert.equal(currentExt().remainingG, 964, task_id);
      assert.ok(!dbDed.hasPrintDeduction(task_id), task_id);
    }
    console.log('   OK: external feed, idle, duplicate, missing mapping, AMS, swap and failure guards');
    printerDed.disconnect();
    await runFleetTest();
    async function runFleetTest() {
      const dir = path.join(tmpRoot, 'fleet');
      const fleetDb = new InventoryDB(dir);
      const config = {
        ip: '127.0.0.1',
        serial: 'MOCKA',
        accessCode: 'private-test-a',
        autoConnect: true,
        autoSyncToInventory: true,
        autoCreateMissing: false,
        autoDeductThirdPartyOnFinish: true,
      };
      fleetDb.updateSettings({ printer: config });
      const other = fleetDb.savePrinter({
        ...config,
        ip: 'localhost',
        serial: 'MOCKB',
        accessCode: 'private-test-b',
      });
      assert.equal(other.printerNo, 2);
      const moved = fleetDb.savePrinter({ ...config, serial: ' mocka ', ip: '127.0.0.3' });
      assert.equal(moved.printerNo, 1);
      assert.equal(fleetDb.getState().settings.additionalPrinters?.length, 1);
      fleetDb.savePrinter(config);
      // 测试中两台设备通过同一个本机 TLS 服务器接收不同主题。
      fleetDb.updateSettings({ additionalPrinters: [{ ...other, ip: config.ip }] });
      const exported = fleetDb.exportJson();
      assert.ok(!exported.includes('private-test-'));
      const spec = fleetDb.addSpec({
        brandId: 'esun',
        material: 'PLA',
        series: 'PLA+',
        colorName: '曜石黑',
        colorHex: '#1A1A1A',
      }).spec;
      const ids = ['AMS 槽位 1', 'AMS 槽位 1 · 2号机', 'AMS 2 槽位 1 · 2号机'].map((slot) => {
        const sp = fleetDb.quickAddBySpecId(spec.id).spools[0];
        fleetDb.assignSpoolToAmsSlot(sp.id, slot);
        return sp.id;
      });
      const all = () => ids.map((id) => fleetDb.getState().spools.find((s) => s.id === id)!);
      const grams = () => all().map((s) => s.remainingG);
      const fleet = new PrinterFleet({
        db: fleetDb,
        loopbackCa: cert.cert,
        port: broker2Port,
        ftpsPort,
        onEvent: () => {},
      });
      const wait = async (test: () => boolean, name: string, timeout = 4500) => {
        for (let end = Date.now() + timeout; Date.now() < end;) {
          if (test()) return;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('Multi-printer timeout: ' + name);
      };
      const topic = (id: string) => 'device/MOCK' + id + '/report';
      const send = (id: string, print: object, to = id) =>
        subscribers.get(topic(to))!.write(buildMqttPublish(topic(id), JSON.stringify({ print })));
      const tray = {
        id: '0',
        tray_type: 'PLA',
        tray_sub_brands: 'Generic PLA',
        tray_color: '1A1A1AFF',
        tray_info_idx: 'GFL99',
        remain: 100,
      };
      const unit = (id: string) => ({ id, tray: [tray] });
      const running = { gcode_state: 'RUNNING', subtask_name: 'dog-test', task_id: 'same-id' };
      const finish = { gcode_state: 'FINISH', subtask_name: 'dog-test', task_id: 'same-id' };
      try {
        const states = await fleet.startSaved();
        assert.deepEqual(
          states.map((s) => s.connectionState),
          ['connected', 'connected'],
        );
        await wait(
          () => subscribers.has(topic('A')) && subscribers.has(topic('B')),
          'parallel subscriptions',
        );
        send('B', { gcode_state: 'FAILED' }, 'A');
        send('A', { ...running, ams_mapping: [0, 254], ams: { ams: [unit('0')] } });
        send('B', { ...running, ams_mapping: [4, 0], ams: { ams: [unit('0'), unit('1')] } });
        await wait(() => fleet.getStatuses().every((s) => !!s.lastSyncAt), 'independent auto-sync');
        assert.equal(fleet.getStatus(2).amsUnits.length, 2);
        assert.equal(fleet.getStatus(1).amsUnits.length, 1);
        assert.deepEqual(
          all().map((s) => s.status),
          ['in_ams', 'in_ams', 'in_ams'],
        );
        send('A', finish);
        send('B', finish);
        await wait(() => fleetDb.getState().printDeductions?.length === 2, 'concurrent FTPS jobs');
        assert.deepEqual(grams(), [964, 988, 964]);
        send('B', running);
        send('B', finish);
        send('A', running);
        send('A', finish);
        await new Promise((r) => setTimeout(r, 350));
        assert.deepEqual(grams(), [964, 988, 964]);
        // 同色耗材缺少映射时不能按 AMS 顺序猜测，旧余量也不得回写到非 RFID 槽位。
        send('B', { ...running, task_id: 'no-map' });
        send('B', { ...finish, task_id: 'no-map' });
        const old = subscribers.get(topic('A'))!;
        old.destroy();
        await wait(() => fleet.getStatus(1).connectionState !== 'connected', 'offline');
        assert.equal(fleet.getStatus(2).connectionState, 'connected');
        send('B', { ams: { ams: [{ id: '1', tray: [{ id: '0', tray_type: '' }] }] } });
        await wait(() => all()[2].status === 'opened', 'remove one slot');
        assert.deepEqual(
          all().map((s) => s.status),
          ['in_ams', 'in_ams', 'opened'],
        );
        assert.deepEqual(grams(), [964, 988, 964]);
        assert.equal(fleetDb.getState().printDeductions?.length, 2);
        assert.match(fleet.getStatus(2).deductionNotice ?? '', /未上报/);
        assert.equal(fleet.getStatus(1).deductionNotice, undefined);
        await wait(
          () => subscribers.get(topic('A')) !== old && fleet.getStatus(1).connectionState === 'connected',
          'auto-reconnect',
          8500,
        );
        send('A', { ams: { ams: [unit('0')] } });
        await wait(() => fleet.getStatus(1).amsUnits.length === 1, 'reconnect report');
        assert.equal(fleet.getStatus(1).amsUnits[0].trays[0].matchedSpoolId, ids[0]);
        assert.equal(new InventoryDB(dir).hasPrintDeduction('same-id', 2), true);
        // 不同机器的整机序列号不能写入本机。已有扣料、另一台的服务不受影响。
        const beforeMismatch = all();
        send('A', {
          upgrade_state: { sn: 'ANOTHER00000001' },
          ams: { ams: [{ id: '0', tray: [{ id: '0' }] }] },
        });
        await wait(() => fleet.getStatus(1).connectionState === 'error', 'machine identity mismatch');
        assert.match(fleet.getStatus(1).error ?? '', /序列号不符/);
        assert.equal(fleet.getStatus(2).connectionState, 'connected');
        assert.equal(fleet.syncToInventory(1).ok, false);
        assert.deepEqual(all(), beforeMismatch);
        for (let i = 0; i < 52; i++)
          fleetDb.deductThirdPartyPrintUsage({
            printerNo: 1,
            jobKey: 'load-' + i,
            subtaskName: 'load',
            usageBySlotLabel: new Map([['AMS 槽位 1', 1]]),
          });
        const reload = new InventoryDB(dir);
        assert.equal(reload.getState().printDeductions?.length, 51);
        assert.equal(reload.hasPrintDeduction('same-id', 2), true);
        assert.equal(reload.hasPrintDeduction('same-id', 1), false);
        assert.ok(reload.hasProcessedJob('same-id', 1));
        assert.equal(
          reload.deductThirdPartyPrintUsage({
            jobKey: 'same-id',
            printerNo: 1,
            subtaskName: 'replay',
            usageBySlotLabel: new Map([['AMS 槽位 1', 1]]),
          }).changed,
          false,
        );
        assert.ok(fleetDb.importJson(exported, 'replace').ok);
        assert.equal(fleetDb.getSettings().additionalPrinters?.[0].accessCode, 'private-test-b');
        console.log(
          '   OK: two MQTT clients, three AMS units, simultaneous same-ID jobs, replay, scoped unload, reconnect, backup.',
        );
      } finally {
        fleet.stop();
      }
    }
    await new Promise<void>((resolve) => broker2.close(() => resolve()));
    await new Promise<void>((resolve) => ftpsServer.close(() => resolve()));

    // 8b) Standalone dist-electron/bambu-sync.cjs daemon handoff & clean shutdown
    const daemonScript = path.resolve(process.cwd(), 'dist-electron', 'bambu-sync.cjs');
    assert.ok(
      fs.existsSync(daemonScript),
      'Expected dist-electron/bambu-sync.cjs to exist (run npm run build first)',
    );
    const tmpDaemonDir = path.join(tmpRoot, 'daemon-data');
    const daemonDb = new InventoryDB(tmpDaemonDir);
    daemonDb.updateSettings({ backgroundSync: { enabled: true, launchAtLogin: false } });
    const lockFile = path.join(tmpDaemonDir, 'desktop-active.lock');
    const pidFile = path.join(tmpDaemonDir, 'sync-daemon.pid');
    const stateFile = path.join(tmpDaemonDir, 'sync-daemon-state.json');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid }), 'utf-8');

    const daemonProc = spawn(process.execPath, [daemonScript, '--data-dir', tmpDaemonDir], {
      stdio: 'ignore',
    });

    const waitForState = async (pred: (s: Record<string, unknown>) => boolean, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (fs.existsSync(stateFile)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf-8')) as Record<string, unknown>;
            if (pred(parsed)) return parsed;
          } catch {
            // retry
          }
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('Timed out waiting for sync-daemon-state.json condition');
    };

    const pausedState = await waitForState((s) => s.pausedByDesktop === true);
    assert.equal(pausedState.running, true);

    fs.unlinkSync(lockFile);
    daemonProc.kill('SIGUSR2');
    const resumedState = await waitForState((s) => s.pausedByDesktop === false);
    assert.equal(resumedState.running, true);

    const exitCode = await new Promise<number | null>((resolve) => {
      daemonProc.once('exit', (code) => resolve(code));
      daemonProc.kill('SIGTERM');
    });
    assert.equal(exitCode, 0, 'Expected daemon to exit cleanly with code 0');
    assert.equal(fs.existsSync(pidFile), false, 'Expected sync-daemon.pid to be removed on exit');
    console.log('   OK: FTPS third-party auto-deduction & standalone sync daemon handoff passed!');
    console.log('\nALL SMOKE TESTS PASSED!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('Smoke test FAILED:', err);
  process.exit(1);
});
