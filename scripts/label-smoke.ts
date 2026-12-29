import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LabelConfirmInput, OcrResultPayload } from '../src/shared/types';
import { CompanionServer } from '../electron/companionServer';
import { InventoryDB } from '../electron/db';
import { parseThirdPartyLabel } from '../electron/labelParser';
import { runMacVisionOcr } from '../electron/ocr';
import { matchBambuLabel } from '../electron/ocrParser';

export function renderLabelPng(outPath: string, rows: Array<string | [string, string]>): void {
  const normalized: string[][] = rows.map((r) => (Array.isArray(r) ? [r[0], r[1]] : [r]));
  const twoCol = normalized.some((r) => r.length > 1);
  const w = twoCol ? 1120 : 1000;
  const lineStep = twoCol ? 72 : 68;
  const h = Math.max(520, normalized.length * lineStep + 140);
  const fontSize = twoCol ? 34 : 36;

  const swiftCode = `
import AppKit
import CoreGraphics
let w = ${w}, h = ${h}
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
NSColor.white.setFill()
NSRect(x: 0, y: 0, width: w, height: h).fill()
let font = NSFont.boldSystemFont(ofSize: ${fontSize})
let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.black]
let rows: [[String]] = ${JSON.stringify(normalized)}
for (i, row) in rows.enumerated() {
  let y = CGFloat(h - 90 - i * ${lineStep})
  if row.count >= 1 {
    (row[0] as NSString).draw(at: NSPoint(x: 50, y: y), withAttributes: attrs)
  }
  if row.count >= 2 {
    (row[1] as NSString).draw(at: NSPoint(x: 520, y: y), withAttributes: attrs)
  }
}
NSGraphicsContext.restoreGraphicsState()
let png = rep.representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: ${JSON.stringify(outPath)}))
`;
  execFileSync('swift', ['-'], { input: swiftCode, stdio: ['pipe', 'pipe', 'inherit'] });
}

export async function runLabelSmoke(): Promise<void> {
  const ocrBinaryPath = path.resolve(process.cwd(), 'dist-electron/bambu-ocr');
  assert.ok(fs.existsSync(ocrBinaryPath), `[setup] Missing OCR binary: ${ocrBinaryPath}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-label-smoke-'));
  const db = new InventoryDB(path.join(tmpRoot, 'db'));
  const server = new CompanionServer({
    db,
    certDir: path.join(tmpRoot, 'tls'),
    staticDir: path.resolve(process.cwd(), 'dist'),
    ocrBinaryPath,
    preferredPort: 19543,
    onEvent: () => {},
  });

  try {
    const status = await server.start('127.0.0.1');
    assert.equal(status.running, true, '[setup] CompanionServer failed to start');

    assert.equal(status.protocol, 'https');
    const ca = fs.readFileSync(path.join(tmpRoot, 'tls', 'cert.pem'));
    const postJson = <T>(pathname: string, payload: unknown): Promise<{ statusCode: number; body: T }> =>
      new Promise((resolve, reject) => {
        const bodyStr = JSON.stringify(payload);
        const url = `${status.protocol}://127.0.0.1:${status.port}${pathname}`;
        const headers = {
          Authorization: 'Bearer ' + status.token,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyStr),
          'x-bambu-epoch': db.scanEpoch,
          'x-operation-id': randomUUID(),
        };
        const onRes = (res: IncomingMessage) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8');
            try {
              resolve({ statusCode: res.statusCode ?? 0, body: JSON.parse(raw) as T });
            } catch (err) {
              reject(
                new Error(
                  `[http:${pathname}] Non-JSON response (${res.statusCode}): ${raw.slice(0, 300)}; ${String(err)}`,
                ),
              );
            }
          });
        };
        const req = https.request(url, { method: 'POST', ca, agent: false, headers }, onRes);
        req.on('error', reject);
        req.write(bodyStr);
        req.end();
      });

    const postOcr = async (
      caseName: string,
      imgPath: string,
      opts: {
        mode?: 'add' | 'lookup';
        spoolFormat?: 'auto' | 'spool' | 'refill';
        live?: boolean;
        skipSpecId?: string;
        skipScanId?: string;
      } = {},
    ): Promise<OcrResultPayload> => {
      const b64 = fs.readFileSync(imgPath).toString('base64');
      const res = await postJson<OcrResultPayload>('/api/ocr', {
        imageBase64: `data:image/png;base64,${b64}`,
        mode: 'add',
        spoolFormat: 'auto',
        ...opts,
      });
      assert.equal(
        res.statusCode,
        200,
        `[${caseName}] /api/ocr HTTP ${res.statusCode}: ${JSON.stringify(res.body)}`,
      );
      return res.body;
    };

    const postConfirm = async (caseName: string, input: LabelConfirmInput): Promise<OcrResultPayload> => {
      const res = await postJson<OcrResultPayload>('/api/confirm', input);
      assert.equal(
        res.statusCode,
        200,
        `[${caseName}] /api/confirm HTTP ${res.statusCode}: ${JSON.stringify(res.body)}`,
      );
      return res.body;
    };

    const makeImg = (name: string, rows: Array<string | [string, string]>) => {
      const p = path.join(tmpRoot, `${name}.png`);
      renderLabelPng(p, rows);
      return p;
    };

    console.log('L1) Checking official Bambu Lab labels (regression: code + old series/color)...');
    {
      const img = makeImg('bambu-code', [
        'Bambu Lab',
        'PLA Basic',
        'Bambu Green',
        '10501',
        'Filament Refill',
        '1kg',
      ]);
      const res = await postOcr('bambu-official-code', img);
      assert.equal(res.status, 'added', `[bambu-official-code] Expected added, got ${JSON.stringify(res)}`);
      assert.equal(res.spec?.id, 'bambu-10501', `[bambu-official-code] Wrong spec: ${res.spec?.id}`);
      assert.equal(res.format, 'refill', `[bambu-official-code] Wrong format: ${res.format}`);
      assert.equal(res.matchReason, 'code', `[bambu-official-code] Wrong matchReason: ${res.matchReason}`);
    }
    {
      const img = makeImg('bambu-old-no-code', ['Bambu Lab', 'PLA Matte', 'Charcoal', 'With Spool', '1kg']);
      const res = await postOcr('bambu-old-series-color', img);
      assert.equal(
        res.status,
        'added',
        `[bambu-old-series-color] Expected added, got ${JSON.stringify(res)}`,
      );
      assert.equal(res.spec?.id, 'bambu-11101', `[bambu-old-series-color] Wrong spec: ${res.spec?.id}`);
      assert.equal(res.format, 'spool', `[bambu-old-series-color] Wrong format: ${res.format}`);
      assert.equal(
        res.matchReason,
        'series_color',
        `[bambu-old-series-color] Wrong matchReason: ${res.matchReason}`,
      );
    }

    console.log('L2) Checking SUNLU bilingual label, Klein Blue, 0.5kg & net vs gross weight...');
    {
      const img = makeImg('sunlu-bilingual', [
        'SUNLU',
        '产品名称 Product Name：PLA+ 2.0',
        '颜色 Color：黑色 Black',
        '净重 1kg',
        '毛重 1.3kg',
      ]);
      const res = await postOcr('sunlu-bilingual-weight', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[sunlu-bilingual-weight] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[sunlu-bilingual-weight] Wrong brand: ${JSON.stringify(res.draft)}`,
      );
      assert.equal(
        res.draft?.series,
        'PLA+ 2.0',
        `[sunlu-bilingual-weight] Wrong series: ${res.draft?.series}`,
      );
      assert.equal(
        res.draft?.colorName,
        '黑色',
        `[sunlu-bilingual-weight] Wrong color: ${res.draft?.colorName}`,
      );
      assert.equal(
        res.draft?.specId,
        'sunlu-PLA+_2.0-黑色',
        `[sunlu-bilingual-weight] Wrong specId: ${res.draft?.specId}`,
      );
      assert.equal(
        res.draft?.netWeightG,
        1000,
        `[sunlu-bilingual-weight] Expected 1000g (not gross 1300g), got ${res.draft?.netWeightG}`,
      );
      assert.deepEqual(
        res.draft?.missing,
        [],
        `[sunlu-bilingual-weight] Unexpected missing: ${JSON.stringify(res.draft?.missing)}`,
      );
    }
    {
      const img = makeImg('sunlu-klein-blue', [
        'SUNLU',
        'PLA+ 2.0',
        'Color: Klein Blue',
        'Net Weight: 0.5kg',
        'Gross Weight: 0.75kg',
      ]);
      const res = await postOcr('sunlu-en-klein-blue-500g', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[sunlu-en-klein-blue-500g] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[sunlu-en-klein-blue-500g] Wrong brand: ${res.draft?.brandId}`,
      );
      assert.equal(
        res.draft?.series,
        'PLA+ 2.0',
        `[sunlu-en-klein-blue-500g] Wrong series: ${res.draft?.series}`,
      );
      assert.equal(
        res.draft?.colorName,
        '克莱因蓝',
        `[sunlu-en-klein-blue-500g] Expected 克莱因蓝, got ${res.draft?.colorName}`,
      );
      assert.equal(
        res.draft?.specId,
        'sunlu-PLA+_2.0-克莱因蓝',
        `[sunlu-en-klein-blue-500g] Wrong specId: ${res.draft?.specId}`,
      );
      assert.equal(
        res.draft?.netWeightG,
        500,
        `[sunlu-en-klein-blue-500g] Expected 500g, got ${res.draft?.netWeightG}`,
      );
    }

    console.log('L3) Checking eSUN Fire Engine Red & preventing degrade to plain Red...');
    {
      const img = makeImg('esun-fire-engine-red', ['eSUN', 'PLA Basic', 'Fire Engine Red', '1kg']);
      const res = await postOcr('esun-fire-engine-red', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[esun-fire-engine-red] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(res.draft?.brandId, 'esun', `[esun-fire-engine-red] Wrong brand: ${res.draft?.brandId}`);
      assert.equal(
        res.draft?.series,
        'PLA Basic',
        `[esun-fire-engine-red] Wrong series: ${res.draft?.series}`,
      );
      assert.equal(
        res.draft?.colorName,
        '消防红',
        `[esun-fire-engine-red] Expected 消防红, got ${res.draft?.colorName}`,
      );
      assert.equal(
        res.draft?.specId,
        'esun-PLA_Basic-消防红',
        `[esun-fire-engine-red] Wrong specId: ${res.draft?.specId}`,
      );
    }
    {
      // SUNLU PLA+ has 红色 but NO 消防红: "Fire Engine Red" must stay 消防红 and must NOT degrade to 红色
      const img = makeImg('sunlu-fire-engine-red', ['SUNLU', 'PLA+', 'Color: Fire Engine Red', '1kg']);
      const res = await postOcr('fire-engine-red-no-plain-red', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[fire-engine-red-no-plain-red] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[fire-engine-red-no-plain-red] Wrong brand: ${res.draft?.brandId}`,
      );
      assert.equal(
        res.draft?.colorName,
        '消防红',
        `[fire-engine-red-no-plain-red] Must not become 红色, got ${res.draft?.colorName}`,
      );
      assert.notEqual(
        res.draft?.specId,
        'sunlu-PLA+-红色',
        `[fire-engine-red-no-plain-red] Must not bind to sunlu-PLA+-红色`,
      );
      assert.equal(
        res.draft?.specId,
        undefined,
        `[fire-engine-red-no-plain-red] Expected no exact specId, got ${res.draft?.specId}`,
      );
    }

    console.log('L4) Checking true two-column table layout & stacked next-line layout...');
    {
      const img = makeImg('layout-two-col', [
        ['品牌 Brand', '三绿 SUNLU'],
        ['产品名称', 'PLA+ 2.0'],
        ['颜色 Color', '克莱因蓝'],
        ['净重 Net Weight', '0.5kg'],
        ['毛重 Gross Wt', '0.75kg'],
      ]);
      const res = await postOcr('layout-two-columns', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[layout-two-columns] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[layout-two-columns] Wrong brand: ${JSON.stringify(res.draft)}`,
      );
      assert.equal(res.draft?.series, 'PLA+ 2.0', `[layout-two-columns] Wrong series: ${res.draft?.series}`);
      assert.equal(
        res.draft?.colorName,
        '克莱因蓝',
        `[layout-two-columns] Wrong color: ${res.draft?.colorName}`,
      );
      assert.equal(
        res.draft?.netWeightG,
        500,
        `[layout-two-columns] Expected 500g, got ${res.draft?.netWeightG}`,
      );
      assert.equal(
        res.draft?.specId,
        'sunlu-PLA+_2.0-克莱因蓝',
        `[layout-two-columns] Wrong specId: ${res.draft?.specId}`,
      );
    }
    {
      const img = makeImg('layout-next-line', [
        'eSUN',
        '产品名称',
        'PLA Matte',
        '颜色 Color',
        '薄荷绿',
        '净重 Net Weight',
        '0.5kg',
        '毛重 Gross Weight',
        '0.8kg',
      ]);
      const res = await postOcr('layout-next-line', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[layout-next-line] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(res.draft?.brandId, 'esun', `[layout-next-line] Wrong brand: ${res.draft?.brandId}`);
      assert.equal(res.draft?.series, 'PLA Matte', `[layout-next-line] Wrong series: ${res.draft?.series}`);
      assert.equal(res.draft?.colorName, '薄荷绿', `[layout-next-line] Wrong color: ${res.draft?.colorName}`);
      assert.equal(
        res.draft?.netWeightG,
        500,
        `[layout-next-line] Expected 500g, got ${res.draft?.netWeightG}`,
      );
      assert.equal(
        res.draft?.specId,
        'esun-PLA_Matte-薄荷绿',
        `[layout-next-line] Wrong specId: ${res.draft?.specId}`,
      );
    }

    console.log('L5) Checking anti-Bambu guards (compatibility notices + 10100 / similar batch numbers)...');
    {
      const img = makeImg('compat-sunlu', [
        'SUNLU',
        'PLA Basic',
        'Jade White',
        '适用拓竹 / Compatible with Bambu Lab',
        '1kg',
      ]);
      const res = await postOcr('anti-bambu-compat-known-brand', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[anti-bambu-compat-known-brand] Must not match Bambu, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[anti-bambu-compat-known-brand] Expected sunlu, got ${res.draft?.brandId}`,
      );
    }
    {
      const img = makeImg('compat-unknown', [
        '七竹',
        'PLA Basic',
        'Jade White',
        '适用拓竹',
        'Compatible with Bambu Lab',
        '1kg',
      ]);
      const res = await postOcr('anti-bambu-compat-unknown-brand', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[anti-bambu-compat-unknown-brand] Must not match Bambu, got ${JSON.stringify(res)}`,
      );
      assert.notEqual(
        res.draft?.brandId,
        'bambu-lab',
        `[anti-bambu-compat-unknown-brand] Must not be bambu-lab`,
      );
    }
    {
      const img = makeImg('batch-10100-sunlu', ['SUNLU', 'PLA+', '颜色：黑色', '批次号：10100', '1kg']);
      const res = await postOcr('anti-bambu-batch-10100-sunlu', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[anti-bambu-batch-10100-sunlu] Must not match Bambu 10100, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[anti-bambu-batch-10100-sunlu] Wrong brand: ${res.draft?.brandId}`,
      );
    }
    {
      const img = makeImg('batch-10100-unknown', ['七竹', 'PLA Basic', '颜色：黑色', '批次号：10100', '1kg']);
      const res = await postOcr('anti-bambu-batch-10100-unknown', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[anti-bambu-batch-10100-unknown] Must not match Bambu 10100, got ${JSON.stringify(res)}`,
      );
      assert.notEqual(
        res.draft?.brandId,
        'bambu-lab',
        `[anti-bambu-batch-10100-unknown] Must not be bambu-lab`,
      );
    }
    {
      const img = makeImg('batch-similar-lot', [
        '七竹',
        'PLA Basic',
        '玉石白',
        'Batch No.: 10100',
        'LOT10100',
        '1kg',
      ]);
      const res = await postOcr('anti-bambu-batch-similar', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[anti-bambu-batch-similar] Must not match Bambu 10100, got ${JSON.stringify(res)}`,
      );
      assert.notEqual(res.draft?.brandId, 'bambu-lab', `[anti-bambu-batch-similar] Must not be bambu-lab`);
    }
    {
      // Direct parser regression for similar batch formats without Bambu header
      const state = db.getState();
      for (const [tag, sample] of [
        ['similar-batch-lot', '七竹\nPLA Basic\n玉石白\nLOT10100\n1kg'],
        ['similar-batch-hyphen-prefix', '七竹\nPLA Basic\n玉石白\n2025-10100\n1kg'],
        ['similar-batch-hyphen-suffix', '七竹\nPLA Basic\n玉石白\n10100-01\n1kg'],
        ['unlabeled-10100-wrong-color', '七竹\nPLA Basic\n黑色\n10100\n1kg'],
      ] as const) {
        const hit = matchBambuLabel(sample, state.brands, state.specs);
        assert.equal(hit, undefined, `[${tag}] Expected undefined, got ${JSON.stringify(hit)}`);
      }
    }

    console.log('L6) Checking 1-letter OCR brand typo (SUNLU -> SUNLV)...');
    {
      const img = makeImg('sunlv-typo', ['SUNLV', 'PLA+ 2.0', '颜色：黑色', '1kg']);
      const res = await postOcr('fuzzy-sunlv-vision', img);
      assert.equal(
        res.status,
        'third_party_draft',
        `[fuzzy-sunlv-vision] Expected draft, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.brandId,
        'sunlu',
        `[fuzzy-sunlv-vision] Expected sunlu, got ${JSON.stringify(res.draft)}`,
      );
      assert.equal(res.draft?.series, 'PLA+ 2.0', `[fuzzy-sunlv-vision] Wrong series: ${res.draft?.series}`);
      assert.equal(res.draft?.colorName, '黑色', `[fuzzy-sunlv-vision] Wrong color: ${res.draft?.colorName}`);

      // Also verify direct parser fuzzy logic in case Vision customWords auto-corrected SUNLV -> SUNLU
      const state = db.getState();
      const direct = parseThirdPartyLabel(
        [
          { text: 'SUNLV', confidence: 0.9, x: 0.05, y: 0.05, w: 0.25, h: 0.08 },
          { text: 'PLA+ 2.0', confidence: 0.9, x: 0.05, y: 0.2, w: 0.3, h: 0.07 },
          { text: '颜色：黑色', confidence: 0.9, x: 0.05, y: 0.35, w: 0.3, h: 0.07 },
        ],
        state.brands,
        state.specs,
        state.labelMemory ?? [],
      );
      assert.equal(
        direct.draft.brandId,
        'sunlu',
        `[fuzzy-sunlv-direct] Expected sunlu, got ${JSON.stringify(direct.draft)}`,
      );
      assert.equal(
        direct.raw.brand,
        'sunlu',
        `[fuzzy-sunlv-direct] Expected raw.brand=sunlu, got ${direct.raw.brand}`,
      );
    }

    console.log(
      'L7) Checking unknown brand "七竹" lifecycle (first -> confirm -> auto-add -> new color + raw brand preservation)...',
    );
    let qizhuBrandId = '';
    {
      const qizhuBlackImg = makeImg('qizhu-black', ['七竹', 'PLA+', '颜色：黑色', '净重：1kg']);
      const scan1 = await postOcr('qizhu-first-scan', qizhuBlackImg);
      assert.equal(
        scan1.status,
        'third_party_draft',
        `[qizhu-first-scan] Expected draft, got ${JSON.stringify(scan1)}`,
      );
      assert.ok(scan1.scanId, '[qizhu-first-scan] Missing scanId');
      assert.equal(scan1.draft?.brandId, undefined, `[qizhu-first-scan] Unknown brand must not have brandId`);
      assert.ok(
        scan1.draft?.missing.includes('brand'),
        `[qizhu-first-scan] Expected missing brand, got ${JSON.stringify(scan1.draft?.missing)}`,
      );
      assert.equal(
        scan1.draft?.detectedBrandName,
        '七竹',
        `[qizhu-first-scan] Expected guessed 七竹, got ${scan1.draft?.detectedBrandName}`,
      );
      assert.equal(
        scan1.draft?.colorName,
        '黑色',
        `[qizhu-first-scan] Wrong color: ${scan1.draft?.colorName}`,
      );

      const confirm1 = await postConfirm('qizhu-confirm', {
        scanId: scan1.scanId,
        brandName: '七竹',
        material: 'PLA',
        series: 'PLA+',
        colorName: '黑色',
        colorHex: '#111111',
        finish: 'glossy',
        netWeightG: 1000,
        format: 'spool',
        count: 1,
      });
      assert.equal(
        confirm1.status,
        'added',
        `[qizhu-confirm] Expected added, got ${JSON.stringify(confirm1)}`,
      );
      assert.ok(confirm1.spec, '[qizhu-confirm] Missing created spec');
      assert.ok(confirm1.spec.brandId, '[qizhu-confirm] Missing created brandId');
      qizhuBrandId = confirm1.spec.brandId;
      const qizhuBlackSpecId = confirm1.spec.id;

      // Re-scan exact same label -> must auto-add from memory
      const scan2 = await postOcr('qizhu-repeat-auto-add', qizhuBlackImg);
      assert.equal(
        scan2.status,
        'added',
        `[qizhu-repeat-auto-add] Expected auto-added, got ${JSON.stringify(scan2)}`,
      );
      assert.equal(
        scan2.matchReason,
        'memory',
        `[qizhu-repeat-auto-add] Expected matchReason=memory, got ${scan2.matchReason}`,
      );
      assert.equal(
        scan2.spec?.id,
        qizhuBlackSpecId,
        `[qizhu-repeat-auto-add] Wrong specId: ${scan2.spec?.id}`,
      );

      // New color of same brand -> brand & series pre-filled, NOT auto-added
      const qizhuWhiteImg = makeImg('qizhu-white', ['七竹', 'PLA+', '颜色：白色', '净重：1kg']);
      const scan3 = await postOcr('qizhu-new-color', qizhuWhiteImg);
      assert.equal(
        scan3.status,
        'third_party_draft',
        `[qizhu-new-color] New color must require confirm, got ${JSON.stringify(scan3)}`,
      );
      assert.equal(
        scan3.draft?.brandId,
        qizhuBrandId,
        `[qizhu-new-color] Expected prefilled brandId ${qizhuBrandId}, got ${scan3.draft?.brandId}`,
      );
      assert.equal(
        scan3.draft?.series,
        'PLA+',
        `[qizhu-new-color] Expected prefilled series PLA+, got ${scan3.draft?.series}`,
      );
      assert.equal(
        scan3.draft?.colorName,
        '白色',
        `[qizhu-new-color] Wrong color: ${scan3.draft?.colorName}`,
      );
      assert.equal(scan3.draft?.learned, true, `[qizhu-new-color] Expected learned=true`);
      assert.ok(
        !scan3.draft?.missing.includes('brand'),
        `[qizhu-new-color] Brand should no longer be missing`,
      );
      assert.ok(
        !scan3.draft?.missing.includes('series'),
        `[qizhu-new-color] Series should no longer be missing`,
      );
    }
    {
      // Unknown brand printed as "星辰科技" but confirmed under shorter custom brand name "星辰":
      // raw.brand must stay "星辰科技" even after "星辰" becomes a custom brand matching the text!
      const rawBrandImg = makeImg('unknown-brand-renamed', ['星辰科技', 'PETG', '颜色：蓝色', '净重：1kg']);
      const first = await postOcr('unknown-brand-raw-first', rawBrandImg);
      assert.equal(
        first.status,
        'third_party_draft',
        `[unknown-brand-raw-first] Expected draft, got ${JSON.stringify(first)}`,
      );
      assert.ok(first.scanId, '[unknown-brand-raw-first] Missing scanId');

      const confirmed = await postConfirm('unknown-brand-raw-confirm', {
        scanId: first.scanId,
        brandName: '星辰',
        material: 'PETG',
        series: 'PETG',
        colorName: '蓝色',
        colorHex: '#2266CC',
        finish: 'glossy',
        netWeightG: 1000,
        format: 'spool',
        count: 1,
      });
      assert.equal(
        confirmed.status,
        'added',
        `[unknown-brand-raw-confirm] Expected added, got ${JSON.stringify(confirmed)}`,
      );

      // Verify raw.brand stayed stable using real Vision OCR lines after custom brand creation
      const ocrOut = await runMacVisionOcr(rawBrandImg, ocrBinaryPath);
      const state = db.getState();
      const reparsed = parseThirdPartyLabel(ocrOut.lines, state.brands, state.specs, state.labelMemory ?? []);
      assert.equal(
        reparsed.raw.brand,
        '星辰科技',
        `[unknown-brand-raw-preserved] raw.brand drifted to ${reparsed.raw.brand}`,
      );
      assert.ok(reparsed.remembered, '[unknown-brand-raw-preserved] Expected remembered memory hit');

      const repeat = await postOcr('unknown-brand-raw-repeat', rawBrandImg);
      assert.equal(
        repeat.status,
        'added',
        `[unknown-brand-raw-repeat] Expected auto-added, got ${JSON.stringify(repeat)}`,
      );
      assert.equal(
        repeat.matchReason,
        'memory',
        `[unknown-brand-raw-repeat] Expected memory hit, got ${repeat.matchReason}`,
      );
      assert.equal(repeat.spec?.id, confirmed.spec?.id, `[unknown-brand-raw-repeat] Spec mismatch`);
    }

    console.log('L8) Checking missing / unknown colors never auto-stock or mis-match...');
    {
      const missingColorImg = makeImg('qizhu-missing-color', ['七竹', 'PLA+', '净重：1kg']);
      const res = await postOcr('missing-color-qizhu', missingColorImg);
      assert.equal(
        res.status,
        'third_party_draft',
        `[missing-color-qizhu] Missing color must not auto-add, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.colorName,
        '',
        `[missing-color-qizhu] Expected empty colorName, got ${res.draft?.colorName}`,
      );
      assert.ok(
        res.draft?.missing.includes('color'),
        `[missing-color-qizhu] Expected missing color, got ${JSON.stringify(res.draft?.missing)}`,
      );
      assert.equal(
        res.draft?.specId,
        undefined,
        `[missing-color-qizhu] Expected no specId, got ${res.draft?.specId}`,
      );
    }
    {
      const unknownColorImg = makeImg('qizhu-unknown-color', ['七竹', 'PLA+', '颜色：极光蓝', '净重：1kg']);
      const res = await postOcr('unknown-color-qizhu', unknownColorImg);
      assert.equal(
        res.status,
        'third_party_draft',
        `[unknown-color-qizhu] Unknown color must not auto-add, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.colorName,
        '极光蓝',
        `[unknown-color-qizhu] Must preserve 极光蓝 (not degrade to 蓝色), got ${res.draft?.colorName}`,
      );
      assert.equal(
        res.draft?.specId,
        undefined,
        `[unknown-color-qizhu] Expected no specId, got ${res.draft?.specId}`,
      );
    }
    {
      const sunluMissingImg = makeImg('sunlu-missing-color', ['SUNLU', 'PLA+ 2.0', '净重：1kg']);
      const res = await postOcr('missing-color-sunlu', sunluMissingImg);
      assert.equal(
        res.status,
        'third_party_draft',
        `[missing-color-sunlu] Missing color must not auto-add, got ${JSON.stringify(res)}`,
      );
      assert.equal(
        res.draft?.colorName,
        '',
        `[missing-color-sunlu] Expected empty colorName, got ${res.draft?.colorName}`,
      );
      assert.ok(res.draft?.missing.includes('color'), `[missing-color-sunlu] Expected missing color`);
      assert.equal(res.draft?.specId, undefined, `[missing-color-sunlu] Expected no specId`);
    }

    console.log('L9) Checking series correction A -> B reuse across different colors...');
    {
      const sunluRedImg = makeImg('series-a-to-b-sunlu-1', ['SUNLU', 'PLA+', '颜色：红色', '净重：1kg']);
      const scanA = await postOcr('series-a-to-b-sunlu-first', sunluRedImg);
      assert.equal(
        scanA.status,
        'third_party_draft',
        `[series-a-to-b-sunlu-first] Expected draft, got ${JSON.stringify(scanA)}`,
      );
      assert.ok(scanA.scanId, '[series-a-to-b-sunlu-first] Missing scanId');
      assert.equal(
        scanA.draft?.series,
        'PLA+',
        `[series-a-to-b-sunlu-first] Expected initial series A=PLA+, got ${scanA.draft?.series}`,
      );

      // User corrects series from A ("PLA+") to B ("PLA+ 快打")
      const confirmB = await postConfirm('series-a-to-b-sunlu-confirm', {
        scanId: scanA.scanId,
        brandId: 'sunlu',
        material: 'PLA',
        series: 'PLA+ 快打',
        colorName: '红色',
        colorHex: '#BB4041',
        finish: 'glossy',
        netWeightG: 1000,
        format: 'spool',
        count: 1,
      });
      assert.equal(
        confirmB.status,
        'added',
        `[series-a-to-b-sunlu-confirm] Expected added, got ${JSON.stringify(confirmB)}`,
      );
      assert.equal(
        confirmB.spec?.series,
        'PLA+ 快打',
        `[series-a-to-b-sunlu-confirm] Expected series B=PLA+ 快打`,
      );

      // Scan a DIFFERENT color with same brand & same "PLA+" wording -> must pre-fill B ("PLA+ 快打")
      const sunluGreenImg = makeImg('series-a-to-b-sunlu-2', ['SUNLU', 'PLA+', '颜色：绿色', '净重：1kg']);
      const scanNextColor = await postOcr('series-a-to-b-sunlu-next-color', sunluGreenImg);
      assert.equal(
        scanNextColor.status,
        'third_party_draft',
        `[series-a-to-b-sunlu-next-color] Expected draft, got ${JSON.stringify(scanNextColor)}`,
      );
      assert.equal(scanNextColor.draft?.brandId, 'sunlu', `[series-a-to-b-sunlu-next-color] Wrong brand`);
      assert.equal(
        scanNextColor.draft?.series,
        'PLA+ 快打',
        `[series-a-to-b-sunlu-next-color] Expected prefilled B=PLA+ 快打, got ${scanNextColor.draft?.series}`,
      );
      assert.equal(
        scanNextColor.draft?.colorName,
        '绿色',
        `[series-a-to-b-sunlu-next-color] Wrong color: ${scanNextColor.draft?.colorName}`,
      );
      assert.equal(
        scanNextColor.draft?.specId,
        'sunlu-PLA+_快打-绿色',
        `[series-a-to-b-sunlu-next-color] Wrong specId: ${scanNextColor.draft?.specId}`,
      );
      assert.equal(
        scanNextColor.draft?.learned,
        true,
        `[series-a-to-b-sunlu-next-color] Expected learned=true`,
      );
    }
    {
      // Also verify A -> B cross-color reuse on custom brand "七竹"
      const qizhuMatte1 = makeImg('series-a-to-b-qizhu-1', ['七竹', 'PLA Matte', '颜色：黑色', '净重：1kg']);
      const scanA = await postOcr('series-a-to-b-qizhu-first', qizhuMatte1);
      assert.equal(
        scanA.status,
        'third_party_draft',
        `[series-a-to-b-qizhu-first] Expected draft, got ${JSON.stringify(scanA)}`,
      );
      assert.ok(scanA.scanId, '[series-a-to-b-qizhu-first] Missing scanId');
      assert.equal(scanA.draft?.brandId, qizhuBrandId, `[series-a-to-b-qizhu-first] Wrong brandId`);
      assert.equal(
        scanA.draft?.series,
        'PLA Matte',
        `[series-a-to-b-qizhu-first] Expected A=PLA Matte, got ${scanA.draft?.series}`,
      );

      const confirmB = await postConfirm('series-a-to-b-qizhu-confirm', {
        scanId: scanA.scanId,
        brandId: qizhuBrandId,
        material: 'PLA',
        series: 'PLA 丝绒哑光',
        colorName: '黑色',
        colorHex: '#202020',
        finish: 'matte',
        netWeightG: 1000,
        format: 'spool',
        count: 1,
      });
      assert.equal(
        confirmB.status,
        'added',
        `[series-a-to-b-qizhu-confirm] Expected added, got ${JSON.stringify(confirmB)}`,
      );

      const qizhuMatte2 = makeImg('series-a-to-b-qizhu-2', ['七竹', 'PLA Matte', '颜色：黄色', '净重：1kg']);
      const scanNext = await postOcr('series-a-to-b-qizhu-next-color', qizhuMatte2);
      assert.equal(
        scanNext.status,
        'third_party_draft',
        `[series-a-to-b-qizhu-next-color] Expected draft, got ${JSON.stringify(scanNext)}`,
      );
      assert.equal(scanNext.draft?.brandId, qizhuBrandId, `[series-a-to-b-qizhu-next-color] Wrong brandId`);
      assert.equal(
        scanNext.draft?.series,
        'PLA 丝绒哑光',
        `[series-a-to-b-qizhu-next-color] Expected prefilled B=PLA 丝绒哑光, got ${scanNext.draft?.series}`,
      );
      assert.equal(
        scanNext.draft?.colorName,
        '黄色',
        `[series-a-to-b-qizhu-next-color] Wrong color: ${scanNext.draft?.colorName}`,
      );
      assert.equal(scanNext.draft?.learned, true, `[series-a-to-b-qizhu-next-color] Expected learned=true`);
    }

    console.log('   OK: All label recognition & memory regression cases passed!');
  } finally {
    await server.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runLabelSmoke().catch((err) => {
    console.error('Label smoke test failed:', err);
    process.exit(1);
  });
}
