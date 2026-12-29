import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Brand, FilamentSpec, OcrLine } from '../src/shared/types';
import { CompanionServer } from '../electron/companionServer';
import { InventoryDB } from '../electron/db';
import { parseThirdPartyLabel } from '../electron/labelParser';
import { matchBambuLabel } from '../electron/ocrParser';
import { renderLabelPng } from './label-smoke';

/**
 * 兼容 matchBambuLabel 当前 3 参数与扩展后的第 4 可选参数 OcrLine[]。
 */
const matchBambuWithLines: (
  fullText: string,
  brands: Brand[],
  specs: FilamentSpec[],
  lines?: OcrLine[],
) => ReturnType<typeof matchBambuLabel> = matchBambuLabel;

/**
 * 构造确定性乱序的双列带坐标 OCR 行：
 * 数组顺序故意把右列倒序、左列错位交错，但 (x, y, w, h) 严格构成左右两列对应行。
 */
function buildShuffledTwoColLines(rows: Array<[string, string]>): OcrLine[] {
  const leftCells: OcrLine[] = rows.map(([left], i) => ({
    text: left,
    confidence: 0.95,
    x: 0.05,
    y: Number((0.08 + i * 0.14).toFixed(3)),
    w: 0.44,
    h: 0.08,
  }));
  const rightCells: OcrLine[] = rows.map(([, right], i) => ({
    text: right,
    confidence: 0.95,
    x: 0.56,
    y: Number((0.08 + i * 0.14).toFixed(3)),
    w: 0.34,
    h: 0.08,
  }));

  const shuffled: OcrLine[] = [];
  const n = rows.length;
  for (let i = 0; i < n; i++) {
    const rightIdx = n - 1 - i;
    const leftIdx = (i + 1) % n;
    shuffled.push(rightCells[rightIdx], leftCells[leftIdx]);
  }
  return shuffled;
}

function buildSingleColLines(rows: string[]): OcrLine[] {
  return rows.map((text, i) => ({
    text,
    confidence: 0.94,
    x: 0.05,
    y: Number((0.08 + i * 0.12).toFixed(3)),
    w: 0.85,
    h: 0.07,
  }));
}

function joinOcrLines(lines: OcrLine[]): string {
  return lines.map((l) => l.text).join('\n');
}

export async function runParameterSmoke(): Promise<void> {
  const ocrBinaryPath = path.resolve(process.cwd(), 'dist-electron/bambu-ocr');
  assert.ok(fs.existsSync(ocrBinaryPath), `[param-smoke:setup] Missing OCR binary: ${ocrBinaryPath}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-param-smoke-'));
  const db = new InventoryDB(path.join(tmpRoot, 'db'));
  const server = new CompanionServer({
    db,
    certDir: path.join(tmpRoot, 'tls'),
    staticDir: path.resolve(process.cwd(), 'dist'),
    ocrBinaryPath,
    onEvent: () => {},
  });

  const makeImg = (name: string, rows: Array<string | [string, string]>): string => {
    const outPath = path.join(tmpRoot, `${name}.png`);
    renderLabelPng(outPath, rows);
    return outPath;
  };

  try {
    console.log('P1) Checking brandless Bambu Lab parameter-only partial labels (10502 1kg + 10501 500g)...');
    {
      const rows10502: Array<[string, string]> = [
        ['直径(Diameter)', '1.75±0.03 mm'],
        ['打印温度(Printing Temp)', '190-230°C'],
        ['净重(Net Weight)', '1 kg'],
        ['耗材编码(Filament Code)', '10502'],
        ['烘烤温度(Drying Conditions)', '55°C,8H'],
      ];

      // 1a) Synthetic shuffled 2-column OCR lines
      const state = db.getState();
      const shuffled10502 = buildShuffledTwoColLines(rows10502);
      const hit10502 = matchBambuWithLines(
        joinOcrLines(shuffled10502),
        state.brands,
        state.specs,
        shuffled10502,
      );
      assert.ok(hit10502, '[bambu-param-10502-synth] Expected Bambu match from shuffled 2-col lines');
      assert.equal(
        hit10502.spec.id,
        'bambu-10502',
        `[bambu-param-10502-synth] Wrong spec: ${hit10502.spec.id}`,
      );
      assert.equal(
        hit10502.spec.series,
        'PLA Basic',
        `[bambu-param-10502-synth] Wrong series: ${hit10502.spec.series}`,
      );
      assert.equal(
        hit10502.spec.colorName,
        '圣诞绿',
        `[bambu-param-10502-synth] Wrong color: ${hit10502.spec.colorName}`,
      );

      // 1b) Real Apple Vision + CompanionServer.processOcrImageFile (add + lookup)
      const img10502 = makeImg('bambu-param-10502', rows10502);
      const beforeAdd = db.getState().spools.length;
      const addRes = await server.processOcrImageFile(img10502, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        addRes.status,
        'added',
        `[bambu-param-10502-vision-add] Expected added, got ${JSON.stringify(addRes)}`,
      );
      assert.equal(
        addRes.spec?.id,
        'bambu-10502',
        `[bambu-param-10502-vision-add] Wrong spec: ${addRes.spec?.id}`,
      );
      assert.equal(
        addRes.spec?.series,
        'PLA Basic',
        `[bambu-param-10502-vision-add] Wrong series: ${addRes.spec?.series}`,
      );
      assert.equal(
        addRes.spec?.colorName,
        '圣诞绿',
        `[bambu-param-10502-vision-add] Wrong color: ${addRes.spec?.colorName}`,
      );
      assert.equal(
        db.getState().spools.length,
        beforeAdd + 1,
        '[bambu-param-10502-vision-add] Expected 1 spool added',
      );
      const addedSpool = db.getState().spools.find((s) => s.id === addRes.spoolIds?.[0]);
      assert.ok(addedSpool, '[bambu-param-10502-vision-add] Missing added spool in DB');
      assert.equal(addedSpool.specId, 'bambu-10502');
      assert.equal(
        addedSpool.initialWeightG,
        1000,
        `[bambu-param-10502-vision-add] Expected 1000g, got ${addedSpool.initialWeightG}`,
      );

      const afterAddCount = db.getState().spools.length;
      const lookupRes = await server.processOcrImageFile(img10502, {
        mode: 'lookup',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        lookupRes.status,
        'lookup',
        `[bambu-param-10502-vision-lookup] Expected lookup, got ${JSON.stringify(lookupRes)}`,
      );
      assert.equal(
        lookupRes.spec?.id,
        'bambu-10502',
        `[bambu-param-10502-vision-lookup] Wrong spec: ${lookupRes.spec?.id}`,
      );
      assert.equal(
        lookupRes.totalCount,
        1,
        `[bambu-param-10502-vision-lookup] Expected totalCount=1, got ${lookupRes.totalCount}`,
      );
      assert.equal(
        db.getState().spools.length,
        afterAddCount,
        '[bambu-param-10502-vision-lookup] Lookup must not modify inventory',
      );
    }

    {
      const rows10501: Array<[string, string]> = [
        ['直径(Diameter)', '1.75±0.03 mm'],
        ['打印温度(Printing Temp)', '190-230°C'],
        ['净重(Net Weight)', '500 g'],
        ['耗材编码(Filament Code)', '10501'],
        ['烘烤温度(Drying Conditions)', '55°C,8H'],
      ];

      // 1c) Synthetic shuffled 2-column OCR lines for 10501
      const state = db.getState();
      const shuffled10501 = buildShuffledTwoColLines(rows10501);
      const hit10501 = matchBambuWithLines(
        joinOcrLines(shuffled10501),
        state.brands,
        state.specs,
        shuffled10501,
      );
      assert.ok(hit10501, '[bambu-param-10501-synth] Expected Bambu match from shuffled 2-col lines');
      assert.equal(
        hit10501.spec.id,
        'bambu-10501',
        `[bambu-param-10501-synth] Wrong spec: ${hit10501.spec.id}`,
      );
      assert.equal(
        hit10501.spec.series,
        'PLA Basic',
        `[bambu-param-10501-synth] Wrong series: ${hit10501.spec.series}`,
      );
      assert.equal(
        hit10501.spec.colorName,
        '拓竹绿',
        `[bambu-param-10501-synth] Wrong color: ${hit10501.spec.colorName}`,
      );

      // 1d) Real Apple Vision + CompanionServer.processOcrImageFile (500g add + lookup)
      const img10501 = makeImg('bambu-param-10501-500g', rows10501);
      const beforeAdd = db.getState().spools.length;
      const addRes = await server.processOcrImageFile(img10501, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        addRes.status,
        'added',
        `[bambu-param-10501-500g-add] Expected added, got ${JSON.stringify(addRes)}`,
      );
      assert.equal(
        addRes.spec?.id,
        'bambu-10501',
        `[bambu-param-10501-500g-add] Wrong spec: ${addRes.spec?.id}`,
      );
      assert.equal(
        addRes.spec?.series,
        'PLA Basic',
        `[bambu-param-10501-500g-add] Wrong series: ${addRes.spec?.series}`,
      );
      assert.equal(
        addRes.spec?.colorName,
        '拓竹绿',
        `[bambu-param-10501-500g-add] Wrong color: ${addRes.spec?.colorName}`,
      );
      assert.equal(
        db.getState().spools.length,
        beforeAdd + 1,
        '[bambu-param-10501-500g-add] Expected 1 spool added',
      );
      const addedSpool = db.getState().spools.find((s) => s.id === addRes.spoolIds?.[0]);
      assert.ok(addedSpool, '[bambu-param-10501-500g-add] Missing added spool in DB');
      assert.equal(addedSpool.specId, 'bambu-10501');
      assert.equal(
        addedSpool.initialWeightG,
        500,
        `[bambu-param-10501-500g-add] Expected 500g, got ${addedSpool.initialWeightG}`,
      );
      assert.equal(
        addedSpool.remainingG,
        500,
        `[bambu-param-10501-500g-add] Expected remaining 500g, got ${addedSpool.remainingG}`,
      );

      const afterAddCount = db.getState().spools.length;
      const lookupRes = await server.processOcrImageFile(img10501, {
        mode: 'lookup',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        lookupRes.status,
        'lookup',
        `[bambu-param-10501-500g-lookup] Expected lookup, got ${JSON.stringify(lookupRes)}`,
      );
      assert.equal(
        lookupRes.spec?.id,
        'bambu-10501',
        `[bambu-param-10501-500g-lookup] Wrong spec: ${lookupRes.spec?.id}`,
      );
      assert.equal(
        lookupRes.totalCount,
        1,
        `[bambu-param-10501-500g-lookup] Expected totalCount=1, got ${lookupRes.totalCount}`,
      );
      assert.equal(
        db.getState().spools.length,
        afterAddCount,
        '[bambu-param-10501-500g-lookup] Lookup must not modify inventory',
      );
    }

    console.log('P2) Checking Bambu parameter negative guards (must never auto-add)...');
    {
      const state = db.getState();

      const negativeTwoColCases: Array<{
        tag: string;
        rows: Array<[string, string]>;
        expectBrandId?: string;
      }> = [
        {
          tag: 'neg-only-temp-and-diameter',
          rows: [
            ['直径(Diameter)', '1.75±0.03 mm'],
            ['打印温度(Printing Temp)', '190-230°C'],
            ['净重(Net Weight)', '1 kg'],
            ['烘烤温度(Drying Conditions)', '55°C,8H'],
          ],
        },
        {
          tag: 'neg-lot-10502-only',
          rows: [
            ['直径(Diameter)', '1.75±0.03 mm'],
            ['打印温度(Printing Temp)', '190-230°C'],
            ['净重(Net Weight)', '1 kg'],
            ['Lot:10502', '55°C,8H'],
          ],
        },
        {
          tag: 'neg-other-brand-conflict',
          rows: [
            ['品牌(Brand)', 'SUNLU'],
            ['直径(Diameter)', '1.75±0.03 mm'],
            ['打印温度(Printing Temp)', '190-230°C'],
            ['净重(Net Weight)', '1 kg'],
            ['耗材编码(Filament Code)', '10502'],
            ['烘烤温度(Drying Conditions)', '55°C,8H'],
          ],
          expectBrandId: 'sunlu',
        },
        {
          tag: 'neg-two-different-filament-codes',
          rows: [
            ['直径(Diameter)', '1.75±0.03 mm'],
            ['打印温度(Printing Temp)', '190-230°C'],
            ['净重(Net Weight)', '1 kg'],
            ['耗材编码(Filament Code)', '10502'],
            ['耗材编码(Filament Code)', '10501'],
            ['烘烤温度(Drying Conditions)', '55°C,8H'],
          ],
        },
      ];

      for (const tc of negativeTwoColCases) {
        const lines = buildShuffledTwoColLines(tc.rows);
        const synthHit = matchBambuWithLines(joinOcrLines(lines), state.brands, state.specs, lines);
        assert.equal(
          synthHit,
          undefined,
          `[${tc.tag}:synth] Must not match Bambu, got ${JSON.stringify(synthHit)}`,
        );

        const img = makeImg(tc.tag, tc.rows);
        const spoolsBefore = db.getState().spools.length;
        const res = await server.processOcrImageFile(img, {
          mode: 'add',
          spoolFormat: 'auto',
          source: 'desktop',
        });
        assert.notEqual(
          res.status,
          'added',
          `[${tc.tag}:vision] Must not auto-add, got ${JSON.stringify(res)}`,
        );
        assert.notEqual(res.spec?.brandId, 'bambu-lab', `[${tc.tag}:vision] Must not match bambu-lab`);
        assert.notEqual(res.draft?.brandId, 'bambu-lab', `[${tc.tag}:vision] Draft must not be bambu-lab`);
        if (tc.expectBrandId) {
          assert.equal(
            res.draft?.brandId,
            tc.expectBrandId,
            `[${tc.tag}:vision] Expected draft brand ${tc.expectBrandId}`,
          );
        }
        assert.equal(
          db.getState().spools.length,
          spoolsBefore,
          `[${tc.tag}:vision] Inventory must remain unchanged`,
        );
      }

      // Single bare code "10502" without Bambu parameter structure
      const bareLines = buildSingleColLines(['10502']);
      const bareHit = matchBambuWithLines(joinOcrLines(bareLines), state.brands, state.specs, bareLines);
      assert.equal(
        bareHit,
        undefined,
        `[neg-bare-10502:synth] Must not match Bambu, got ${JSON.stringify(bareHit)}`,
      );

      const bareImg = makeImg('neg-bare-10502', ['10502']);
      const spoolsBeforeBare = db.getState().spools.length;
      const bareRes = await server.processOcrImageFile(bareImg, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.notEqual(
        bareRes.status,
        'added',
        `[neg-bare-10502:vision] Must not auto-add, got ${JSON.stringify(bareRes)}`,
      );
      assert.equal(
        db.getState().spools.length,
        spoolsBeforeBare,
        '[neg-bare-10502:vision] Inventory must remain unchanged',
      );

      // Single-column Lot:10502 with generic params
      const lotSingleLines = buildSingleColLines([
        '直径(Diameter) 1.75±0.03 mm',
        '打印温度(Printing Temp) 190-230°C',
        '净重(Net Weight) 1 kg',
        'Lot:10502',
        '烘烤温度(Drying Conditions) 55°C,8H',
      ]);
      const lotSingleHit = matchBambuWithLines(
        joinOcrLines(lotSingleLines),
        state.brands,
        state.specs,
        lotSingleLines,
      );
      assert.equal(
        lotSingleHit,
        undefined,
        `[neg-lot-10502-single:synth] Must not match Bambu, got ${JSON.stringify(lotSingleHit)}`,
      );
    }

    console.log(
      'P3) Checking 七竹 new-library guard, confirmed-library memory auto-add (brandless / no first line), negatives & generic-only guards...',
    );
    // 开启“已确认标签自动入库”，确保下方“不自动入库”的断言不是因为开关关闭
    db.updateSettings({ autoAddKnownLabels: true });
    assert.equal(
      db.getState().settings.autoAddKnownLabels,
      true,
      '[p3-setup] autoAddKnownLabels must be enabled',
    );

    let qezhuBrandId = '';
    let qezhuSpecId = '';

    const qezhuNoBrandRows = [
      'PETG Basic',
      '1.75mm 3D Printting Filament',
      '哑光大理石- 1KG（N.W.）',
      'Matte Marble 040',
      'N:225-240°C ジ：60-80°C',
      'RoHS GTS Lot:1234567890',
    ];
    const qezhuNoFirstLineRows = [
      '1.75mm 3D Printting Filament',
      '哑光大理石- 1KG（N.W.）',
      'Matte Marble 040',
      'N:225-240°C ジ：60-80°C',
      'RoHS GTS Lot:1234567890',
    ];

    {
      // 3-new) 全新库（尚未确认任何七竹标签）：去品牌 / 去首行局部标签都不能自动入库
      const state = db.getState();
      const memoryCountBefore = (state.labelMemory ?? []).length;

      const noFirstLines = buildSingleColLines(qezhuNoFirstLineRows);
      assert.equal(
        matchBambuWithLines(joinOcrLines(noFirstLines), state.brands, state.specs, noFirstLines),
        undefined,
        '[new-lib-no-first-line:synth] Must not match Bambu',
      );
      const parsedNoFirst = parseThirdPartyLabel(
        noFirstLines,
        state.brands,
        state.specs,
        state.labelMemory ?? [],
      );
      assert.equal(
        parsedNoFirst.remembered,
        undefined,
        '[new-lib-no-first-line:synth] Must not auto-remember in a new library',
      );
      assert.ok(
        parsedNoFirst.draft.missing.includes('series'),
        `[new-lib-no-first-line:synth] Expected missing series/material, got ${JSON.stringify(parsedNoFirst.draft)}`,
      );
      assert.notEqual(
        parsedNoFirst.draft.brandId,
        'bambu-lab',
        '[new-lib-no-first-line:synth] Must not be Bambu',
      );

      const noFirstImg = makeImg('new-lib-qezhu-no-first-line', qezhuNoFirstLineRows);
      const spoolsBefore = db.getState().spools.length;
      const resNoFirst = await server.processOcrImageFile(noFirstImg, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        resNoFirst.status,
        'third_party_draft',
        `[new-lib-no-first-line:vision] Expected draft, got ${JSON.stringify(resNoFirst)}`,
      );
      assert.ok(
        resNoFirst.draft?.missing.includes('series'),
        `[new-lib-no-first-line:vision] Expected missing series/material, got ${JSON.stringify(resNoFirst.draft)}`,
      );
      assert.notEqual(
        resNoFirst.matchReason,
        'memory',
        '[new-lib-no-first-line:vision] Must not be a memory match',
      );
      assert.notEqual(
        resNoFirst.draft?.brandId,
        'bambu-lab',
        '[new-lib-no-first-line:vision] Must not be Bambu',
      );
      assert.equal(
        db.getState().spools.length,
        spoolsBefore,
        '[new-lib-no-first-line:vision] Inventory must remain unchanged',
      );
      // 实时流曾把未拍到第一行的标签当作背景。连续帧可以提示补系列，但禁止自动入库。
      for (const expected of ['reading', 'reading', 'third_party_draft']) {
        const partial = await server.processOcrImageFile(noFirstImg, {
          live: true,
          mode: 'add',
          source: 'mobile',
          clientId: 'partial-layout',
        });
        assert.equal(partial.status, expected);
        assert.equal(partial.draft?.detectedBrandName, '七竹');
        assert.equal(partial.draft?.series, '');
        assert.ok(partial.draft?.missing.includes('series'));
        assert.equal(db.getState().spools.length, spoolsBefore);
      }

      const noBrandLines = buildSingleColLines(qezhuNoBrandRows);
      const parsedNoBrand = parseThirdPartyLabel(
        noBrandLines,
        state.brands,
        state.specs,
        state.labelMemory ?? [],
      );
      assert.equal(
        parsedNoBrand.remembered,
        undefined,
        '[new-lib-no-brand:synth] Must not auto-remember in a new library',
      );
      assert.notEqual(parsedNoBrand.draft.brandId, 'bambu-lab', '[new-lib-no-brand:synth] Must not be Bambu');

      const noBrandImg = makeImg('new-lib-qezhu-no-brand', qezhuNoBrandRows);
      const resNoBrand = await server.processOcrImageFile(noBrandImg, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.notEqual(
        resNoBrand.status,
        'added',
        `[new-lib-no-brand:vision] Must not auto-add, got ${JSON.stringify(resNoBrand)}`,
      );
      assert.notEqual(
        resNoBrand.matchReason,
        'memory',
        '[new-lib-no-brand:vision] Must not be a memory match',
      );
      assert.notEqual(
        resNoBrand.spec?.brandId,
        'bambu-lab',
        '[new-lib-no-brand:vision] Must not match Bambu',
      );
      assert.equal(
        db.getState().spools.length,
        spoolsBefore,
        '[new-lib-no-brand:vision] Inventory must remain unchanged',
      );
      assert.equal(
        (db.getState().labelMemory ?? []).length,
        memoryCountBefore,
        '[new-lib] Unconfirmed drafts must not write label memory',
      );
    }

    {
      const qezhuFullRows = [
        'QEZHU 七竹 PETG Basic',
        '1.75mm 3D Printting Filament',
        '哑光大理石- 1KG（N.W.）',
        'Matte Marble 040',
        'N:225-240°C ジ：60-80°C',
        'RoHS GTS Lot:1234567890',
      ];

      // 3a) Synthetic check before first confirmation
      const state0 = db.getState();
      const fullLines = buildSingleColLines(qezhuFullRows);
      assert.equal(
        matchBambuWithLines(joinOcrLines(fullLines), state0.brands, state0.specs, fullLines),
        undefined,
        '[qezhu-full:synth] Must not match Bambu',
      );
      const parsedFull = parseThirdPartyLabel(
        fullLines,
        state0.brands,
        state0.specs,
        state0.labelMemory ?? [],
      );
      assert.equal(parsedFull.remembered, undefined, '[qezhu-full:synth] First scan must not auto-remember');
      assert.match(
        parsedFull.draft.detectedBrandName ?? '',
        /qezhu|七竹/i,
        `[qezhu-full:synth] Expected brand prefill, got ${JSON.stringify(parsedFull.draft)}`,
      );
      assert.equal(
        parsedFull.draft.material,
        'PETG',
        `[qezhu-full:synth] Expected PETG, got ${parsedFull.draft.material}`,
      );
      assert.match(
        parsedFull.draft.series,
        /petg\s*basic/i,
        `[qezhu-full:synth] Expected PETG Basic, got ${parsedFull.draft.series}`,
      );
      assert.match(
        parsedFull.draft.colorName,
        /大理石|marble/i,
        `[qezhu-full:synth] Expected marble color, got ${parsedFull.draft.colorName}`,
      );
      assert.ok(
        !/1kg|n\.?w|lot|1234567890/i.test(parsedFull.draft.colorName),
        `[qezhu-full:synth] Color name leaked noise: ${parsedFull.draft.colorName}`,
      );
      assert.equal(
        parsedFull.draft.netWeightG,
        1000,
        `[qezhu-full:synth] Expected 1000g, got ${parsedFull.draft.netWeightG}`,
      );

      // 3b) Real Apple Vision first scan -> prefilled draft, preserves first confirmation
      const qezhuFullImg = makeImg('qezhu-full', qezhuFullRows);
      const spoolsBefore = db.getState().spools.length;
      const scan1 = await server.processOcrImageFile(qezhuFullImg, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        scan1.status,
        'third_party_draft',
        `[qezhu-full:vision] First scan must require confirm, got ${JSON.stringify(scan1)}`,
      );
      assert.ok(scan1.scanId, '[qezhu-full:vision] Missing scanId');
      assert.equal(
        db.getState().spools.length,
        spoolsBefore,
        '[qezhu-full:vision] First scan must not auto-add',
      );
      assert.match(
        scan1.draft?.detectedBrandName ?? '',
        /qezhu|七竹/i,
        `[qezhu-full:vision] Expected brand prefill, got ${JSON.stringify(scan1.draft)}`,
      );
      assert.equal(
        scan1.draft?.material,
        'PETG',
        `[qezhu-full:vision] Expected PETG, got ${scan1.draft?.material}`,
      );
      assert.match(
        scan1.draft?.series ?? '',
        /petg\s*basic/i,
        `[qezhu-full:vision] Expected PETG Basic, got ${scan1.draft?.series}`,
      );
      assert.match(
        scan1.draft?.colorName ?? '',
        /大理石|marble/i,
        `[qezhu-full:vision] Expected marble color, got ${scan1.draft?.colorName}`,
      );
      assert.equal(
        scan1.draft?.netWeightG,
        1000,
        `[qezhu-full:vision] Expected 1000g, got ${scan1.draft?.netWeightG}`,
      );

      // Confirm first scan so layout + parameter memory is learned；品牌名优先使用识别草稿里的 detectedBrandName（用户真实品牌：七竹）
      const confirmBrandName = (
        scan1.draft?.detectedBrandName ??
        parsedFull.draft.detectedBrandName ??
        ''
      ).trim();
      assert.ok(
        confirmBrandName,
        `[qezhu-confirm] Missing detectedBrandName in draft: ${JSON.stringify(scan1.draft)}`,
      );
      assert.match(
        confirmBrandName,
        /七竹|qezhu/i,
        `[qezhu-confirm] Unexpected detectedBrandName: ${confirmBrandName}`,
      );
      const confirmed = server.confirmLabel(
        {
          scanId: scan1.scanId,
          brandName: confirmBrandName,
          material: 'PETG',
          series: 'PETG Basic',
          colorName: '哑光大理石',
          colorNameEn: 'Matte Marble',
          colorHex: '#D8D6D0',
          finish: 'marble',
          netWeightG: 1000,
          tempNozzle: '225-240℃',
          tempBed: '60-80℃',
          format: 'spool',
          count: 1,
        },
        'desktop',
      );
      assert.equal(
        confirmed.status,
        'added',
        `[qezhu-confirm] Expected added, got ${JSON.stringify(confirmed)}`,
      );
      assert.ok(confirmed.spec?.brandId, '[qezhu-confirm] Missing created brandId');
      qezhuBrandId = confirmed.spec.brandId;
      assert.ok(confirmed.spec?.id, '[qezhu-confirm] Missing created specId');
      qezhuSpecId = confirmed.spec.id;
      assert.notEqual(qezhuBrandId, 'bambu-lab', '[qezhu-confirm] Confirmed brand must not be Bambu');
      assert.equal(db.getState().spools.length, spoolsBefore + 1, '[qezhu-confirm] Expected 1 spool added');
      assert.ok(
        (db.getState().labelMemory ?? []).some((m) => m.specId === qezhuSpecId),
        '[qezhu-confirm] Confirmation must write label memory for the confirmed spec',
      );
    }

    /** 已确认库的局部标签：合成解析 remembered 命中 + 真实 Vision 自动 added(memory) +1 + lookup 不改库存 */
    const expectMemoryAutoAdd = async (tag: string, rows: string[]): Promise<void> => {
      const state = db.getState();
      const lines = buildSingleColLines(rows);
      assert.equal(
        matchBambuWithLines(joinOcrLines(lines), state.brands, state.specs, lines),
        undefined,
        `[${tag}:synth] Must not match Bambu`,
      );
      const parsed = parseThirdPartyLabel(lines, state.brands, state.specs, state.labelMemory ?? []);
      assert.ok(
        parsed.remembered,
        `[${tag}:synth] Expected remembered memory hit, got ${JSON.stringify(parsed.draft)}`,
      );
      assert.equal(
        parsed.remembered.specId,
        qezhuSpecId,
        `[${tag}:synth] Wrong remembered spec: ${parsed.remembered.specId}`,
      );
      assert.equal(
        parsed.draft.specId,
        qezhuSpecId,
        `[${tag}:synth] Wrong draft spec: ${parsed.draft.specId}`,
      );
      assert.equal(parsed.draft.brandId, qezhuBrandId, `[${tag}:synth] Wrong brand: ${parsed.draft.brandId}`);
      assert.equal(parsed.draft.material, 'PETG', `[${tag}:synth] Wrong material: ${parsed.draft.material}`);
      assert.match(
        parsed.draft.series,
        /petg\s*basic/i,
        `[${tag}:synth] Wrong series: ${parsed.draft.series}`,
      );
      assert.match(
        parsed.draft.colorName,
        /大理石|marble/i,
        `[${tag}:synth] Wrong color: ${parsed.draft.colorName}`,
      );
      assert.deepEqual(
        parsed.draft.missing,
        [],
        `[${tag}:synth] Expected nothing missing, got ${JSON.stringify(parsed.draft.missing)}`,
      );

      const img = makeImg(tag, rows);
      const spoolsBefore = db.getState().spools.length;
      const resAdd = await server.processOcrImageFile(img, {
        mode: 'add',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        resAdd.status,
        'added',
        `[${tag}:vision-add] Expected added(memory), got ${JSON.stringify(resAdd)}`,
      );
      assert.equal(
        resAdd.matchReason,
        'memory',
        `[${tag}:vision-add] Expected matchReason=memory, got ${resAdd.matchReason}`,
      );
      assert.equal(resAdd.spec?.id, qezhuSpecId, `[${tag}:vision-add] Wrong spec: ${resAdd.spec?.id}`);
      assert.equal(
        resAdd.spec?.brandId,
        qezhuBrandId,
        `[${tag}:vision-add] Wrong brand: ${resAdd.spec?.brandId}`,
      );
      assert.equal(resAdd.spoolIds?.length, 1, `[${tag}:vision-add] Expected exactly 1 spool id`);
      assert.equal(db.getState().spools.length, spoolsBefore + 1, `[${tag}:vision-add] Expected +1 spool`);
      const addedSpool = db.getState().spools.find((s) => s.id === resAdd.spoolIds?.[0]);
      assert.ok(addedSpool, `[${tag}:vision-add] Missing added spool in DB`);
      assert.equal(
        addedSpool.specId,
        qezhuSpecId,
        `[${tag}:vision-add] Spool bound to wrong spec: ${addedSpool.specId}`,
      );
      assert.equal(
        addedSpool.initialWeightG,
        1000,
        `[${tag}:vision-add] Expected 1000g, got ${addedSpool.initialWeightG}`,
      );

      const afterAdd = db.getState().spools.length;
      const resLookup = await server.processOcrImageFile(img, {
        mode: 'lookup',
        spoolFormat: 'auto',
        source: 'desktop',
      });
      assert.equal(
        resLookup.status,
        'lookup',
        `[${tag}:vision-lookup] Expected lookup, got ${JSON.stringify(resLookup)}`,
      );
      assert.equal(
        resLookup.spec?.id,
        qezhuSpecId,
        `[${tag}:vision-lookup] Wrong spec: ${resLookup.spec?.id}`,
      );
      assert.equal(resLookup.matchReason, 'memory', `[${tag}:vision-lookup] Expected matchReason=memory`);
      assert.equal(
        db.getState().spools.length,
        afterAdd,
        `[${tag}:vision-lookup] Lookup must not modify inventory`,
      );
    };

    // 3c) 已确认库：去掉 “QEZHU 七竹”、保留 “PETG Basic”，同码同温 -> 自动 added(memory) 同一 spec
    await expectMemoryAutoAdd('qezhu-no-brand', qezhuNoBrandRows);

    // 3d) 已确认库：品牌与材质所在首行整行缺失，但版式 + 同三位码 + 双温与已确认目录唯一一致 -> 自动 added(memory)
    await expectMemoryAutoAdd('qezhu-no-first-line', qezhuNoFirstLineRows);

    {
      // 3e) 已确认库负例：三位色号不同、温度冲突、仅普通色号 10502 + 净重 1kg、七竹 + Filament Code —— 均不得误加
      const negativeCases: Array<{ tag: string; rows: string[] }> = [
        {
          tag: 'neg-qezhu-code-041-no-brand',
          rows: [
            'PETG Basic',
            '1.75mm 3D Printting Filament',
            '哑光大理石- 1KG（N.W.）',
            'Matte Marble 041',
            'N:225-240°C ジ：60-80°C',
            'RoHS GTS Lot:1234567890',
          ],
        },
        {
          tag: 'neg-qezhu-code-041-no-first-line',
          rows: [
            '1.75mm 3D Printting Filament',
            '哑光大理石- 1KG（N.W.）',
            'Matte Marble 041',
            'N:225-240°C ジ：60-80°C',
            'RoHS GTS Lot:1234567890',
          ],
        },
        {
          tag: 'neg-qezhu-temp-conflict-no-brand',
          rows: [
            'PETG Basic',
            '1.75mm 3D Printting Filament',
            '哑光大理石- 1KG（N.W.）',
            'Matte Marble 040',
            'N:190-210°C ジ：35-45°C',
            'RoHS GTS Lot:1234567890',
          ],
        },
        {
          tag: 'neg-qezhu-temp-conflict-no-first-line',
          rows: [
            '1.75mm 3D Printting Filament',
            '哑光大理石- 1KG（N.W.）',
            'Matte Marble 040',
            'N:190-210°C ジ：35-45°C',
            'RoHS GTS Lot:1234567890',
          ],
        },
        {
          tag: 'neg-plain-code-10502-1kg',
          rows: ['10502', '1kg'],
        },
        {
          tag: 'neg-plain-code-10502-net-weight',
          rows: ['色号 10502', '净重(Net Weight) 1kg'],
        },
        {
          tag: 'neg-qizhu-filament-code',
          rows: [
            '七竹',
            '直径(Diameter) 1.75±0.03 mm',
            '打印温度(Printing Temp) 190-230°C',
            '净重(Net Weight) 1 kg',
            '耗材编码(Filament Code) 10502',
            '烘烤温度(Drying Conditions) 55°C,8H',
          ],
        },
      ];

      for (const tc of negativeCases) {
        const state = db.getState();
        const lines = buildSingleColLines(tc.rows);
        assert.equal(
          matchBambuWithLines(joinOcrLines(lines), state.brands, state.specs, lines),
          undefined,
          `[${tc.tag}:synth] Must not match Bambu`,
        );
        const parsed = parseThirdPartyLabel(lines, state.brands, state.specs, state.labelMemory ?? []);
        assert.equal(
          parsed.remembered,
          undefined,
          `[${tc.tag}:synth] Must not hit label memory, got ${JSON.stringify(parsed.remembered)}`,
        );
        assert.notEqual(parsed.draft.brandId, 'bambu-lab', `[${tc.tag}:synth] Must not be Bambu`);

        const img = makeImg(tc.tag, tc.rows);
        const spoolsBefore = db.getState().spools.length;
        const res = await server.processOcrImageFile(img, {
          mode: 'add',
          spoolFormat: 'auto',
          source: 'desktop',
        });
        assert.notEqual(
          res.status,
          'added',
          `[${tc.tag}:vision] Must not auto-add, got ${JSON.stringify(res)}`,
        );
        assert.notEqual(res.matchReason, 'memory', `[${tc.tag}:vision] Must not be a memory match`);
        assert.notEqual(res.spec?.brandId, 'bambu-lab', `[${tc.tag}:vision] Must not match Bambu`);
        assert.notEqual(res.draft?.brandId, 'bambu-lab', `[${tc.tag}:vision] Draft must not be Bambu`);
        assert.equal(
          db.getState().spools.length,
          spoolsBefore,
          `[${tc.tag}:vision] Inventory must remain unchanged`,
        );
      }
    }

    {
      // 3f) Generic-only features -> must NOT blindly guess brand or treat as Bambu
      const state = db.getState();
      const genericCases: Array<{ tag: string; rows: string[] }> = [
        {
          tag: 'generic-petg-params-only',
          rows: ['PETG', '1.75mm', '黑色', '1kg', '225-240°C', '60-80°C', 'RoHS'],
        },
        {
          tag: 'generic-filament-features-only',
          rows: ['1.75mm 3D Printing Filament', '1kg', '200-220°C', '50-60°C', 'RoHS'],
        },
      ];

      for (const tc of genericCases) {
        const lines = buildSingleColLines(tc.rows);
        assert.equal(
          matchBambuWithLines(joinOcrLines(lines), state.brands, state.specs, lines),
          undefined,
          `[${tc.tag}:synth] Must not match Bambu`,
        );
        const parsed = parseThirdPartyLabel(lines, state.brands, state.specs, state.labelMemory ?? []);
        assert.equal(
          parsed.draft.brandId,
          undefined,
          `[${tc.tag}:synth] Must not guess brand from generic features, got ${JSON.stringify(parsed.draft)}`,
        );
        assert.ok(
          parsed.draft.missing.includes('brand'),
          `[${tc.tag}:synth] Expected missing brand, got ${JSON.stringify(parsed.draft.missing)}`,
        );

        const img = makeImg(tc.tag, tc.rows);
        const spoolsBefore = db.getState().spools.length;
        const res = await server.processOcrImageFile(img, {
          mode: 'add',
          spoolFormat: 'auto',
          source: 'desktop',
        });
        assert.notEqual(
          res.status,
          'added',
          `[${tc.tag}:vision] Must not auto-add, got ${JSON.stringify(res)}`,
        );
        assert.notEqual(res.spec?.brandId, 'bambu-lab', `[${tc.tag}:vision] Must not match Bambu`);
        assert.equal(
          res.draft?.brandId,
          undefined,
          `[${tc.tag}:vision] Must not guess brand from generic features, got ${JSON.stringify(res.draft)}`,
        );
        if (res.draft) {
          assert.ok(
            res.draft.missing.includes('brand'),
            `[${tc.tag}:vision] Expected missing brand, got ${JSON.stringify(res.draft.missing)}`,
          );
        }
        assert.equal(
          db.getState().spools.length,
          spoolsBefore,
          `[${tc.tag}:vision] Inventory must remain unchanged`,
        );
      }
    }

    console.log('   OK: All brandless partial-label & parameter recognition regression cases passed!');
  } finally {
    await server.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runParameterSmoke().catch((err) => {
    console.error('Parameter smoke test failed:', err);
    process.exit(1);
  });
}
