'use strict';

const assert = require('node:assert/strict');
const { readTextRecord } = require('../electron/fileAccess.ts');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 构建日志脱敏函数：绝不输出用户名、真实路径、凭据、连接链接、IP 或二维码数据。
 */
function createSanitizer(options = {}) {
  const { sensitivePaths = [], extraSecrets = [] } = options;
  const home = os.homedir();
  const tmp = os.tmpdir();
  let username = '';
  try {
    username = os.userInfo().username || '';
  } catch {
    username = process.env.USER || process.env.LOGNAME || '';
  }

  const replacements = [];
  const addPath = (p, label) => {
    if (!p) return;
    const resolved = path.resolve(p);
    replacements.push([resolved, label]);
    try {
      const real = fs.realpathSync(resolved);
      if (real !== resolved) replacements.push([real, label]);
    } catch {
      // path may not exist yet
    }
  };

  for (const entry of sensitivePaths) {
    if (Array.isArray(entry)) addPath(entry[0], entry[1]);
    else if (typeof entry === 'string') addPath(entry, '<PATH>');
  }
  addPath(process.cwd(), '<WORK>');
  addPath(home, '<HOME>');
  addPath(tmp, '<TMP>');

  // 最长路径优先替换，避免局部覆盖破坏更长匹配
  replacements.sort((a, b) => b[0].length - a[0].length);

  return function sanitize(input) {
    let text = input instanceof Error ? input.message || String(input) : String(input ?? '');

    for (const [target, label] of replacements) {
      if (target && text.includes(target)) {
        text = text.split(target).join(label);
      }
    }
    for (const secret of extraSecrets) {
      if (secret && typeof secret === 'string' && secret.length >= 4 && text.includes(secret)) {
        text = text.split(secret).join('<REDACTED>');
      }
    }

    // 抹去二维码 data URL、连接链接、token、IPv4、macOS 用户路径和用户名
    text = text.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '<REDACTED_DATA_URL>');
    text = text.replace(/\b(?:https?|wss?):\/\/[^\s'"`<>)]+/gi, '<REDACTED_URL>');
    text = text.replace(/([?#&]token=)[^&\s'"`]+/gi, '$1<REDACTED>');
    text = text.replace(
      /\b(?:accessCode|access_code|serial|token)["']?\s*[:=]\s*["']?[^\s,"'}]+/gi,
      '<REDACTED_CRED>',
    );
    text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<REDACTED_IP>');
    text = text.replace(/\/Users\/[^/\s'"`]+/g, '/Users/<USER>');
    text = text.replace(/\/(?:private\/)?(?:var\/folders|tmp)\/[^\s'"`]+/g, '<TMP_PATH>');
    if (username && username.length >= 2) {
      const userRe = new RegExp(`(?<![a-zA-Z0-9_])${escapeRegExp(username)}(?![a-zA-Z0-9_])`, 'g');
      text = text.replace(userRe, '<USER>');
    }
    return text;
  };
}

/**
 * 校验错误提示是否为平实中文指引，且不暴露系统报错、错误码、文件路径或技术术语。
 */
function assertFriendlyChineseError(rawText, context, forbiddenFragments = []) {
  const text = String(rawText ?? '').trim();
  assert.ok(text.length > 0, `[${context}] 未看到错误提示`);

  const chineseChars = text.match(/[\u4e00-\u9fa5]/g) || [];
  assert.ok(chineseChars.length >= 4, `[${context}] 提示缺少清晰中文指引（收到：${text.slice(0, 80)}）`);

  const forbiddenPatterns = [
    {
      name: '系统错误码',
      re: /\b(ENOENT|EACCES|EPERM|EROFS|ENOSPC|EISDIR|ENOTDIR|EEXIST|EBUSY|EADDRINUSE|EHOSTUNREACH|ECONNREFUSED|ETIMEDOUT|EINVAL|EPIPE|SIGKILL|SIGTERM)\b/i,
    },
    {
      name: 'Electron IPC 原始错误前缀',
      re: /Error invoking remote method/i,
    },
    {
      name: 'JS/命令行原始报错',
      re: /\b(TypeError|SyntaxError|RangeError|ReferenceError|Command failed|Unexpected token|Unexpected end|exit code|spawnSync|execFileSync)\b/i,
    },
    {
      name: '底层系统英文报错',
      re: /(no such file or directory|permission denied|read-only file system|is a directory|not a directory|cannot find zipfile|End-of-central-directory|unzip:)/i,
    },
    {
      name: '未翻译技术缩写(JSON/OCR/HEX)',
      re: /\b(JSON|OCR|HEX)\b/i,
    },
    {
      name: '系统绝对路径',
      re: /(?:\/(?:Users|private|var|tmp|Volumes|Applications|Library)\/|[A-Za-z]:\\)/,
    },
  ];

  for (const rule of forbiddenPatterns) {
    assert.ok(!rule.re.test(text), `[${context}] 界面错误提示暴露了${rule.name}`);
  }

  for (const frag of forbiddenFragments) {
    if (frag && text.includes(frag)) {
      assert.fail(`[${context}] 界面错误提示泄露了本地测试路径片段`);
    }
  }
}

/**
 * 参考 scripts/smoke-test.ts，用本地 /usr/bin/zip 生成带 3 色材质与 3D 网格的 Bambu Project .3mf。
 */
function buildColoredThreeMf(outPath, { mixed = false } = {}) {
  const { addModelManifests } = require('../scripts/modelFixture.ts');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-3mf-src-'));
  try {
    addModelManifests(workDir);
    fs.mkdirSync(path.join(workDir, 'Metadata'), { recursive: true });
    fs.mkdirSync(path.join(workDir, '3D', 'Objects'), { recursive: true });

    fs.writeFileSync(
      path.join(workDir, 'Metadata', 'project_settings.config'),
      JSON.stringify(
        {
          filament_colour: ['#00AE42', '#222222', '#E63946'],
          filament_type: mixed ? ['PLA', 'PETG', 'PLA'] : ['PLA', 'PLA', 'PLA'],
          ...(mixed
            ? {
                filament_settings_id: ['PLA Basic', 'PETG HF', 'PLA Basic'],
                filament_diameter: ['1.75', '1.75', '1.75'],
                nozzle_temperature: ['220', '260', '220'],
              }
            : {}),
        },
        null,
        2,
      ),
      'utf-8',
    );

    fs.writeFileSync(
      path.join(workDir, 'Metadata', 'slice_info.config'),
      '<config><plate>' +
        '<filament id="1" type="PLA" color="#00AE42" used_g="' +
        (mixed ? '60' : '36.4') +
        '" />' +
        '<filament id="2" type="' +
        (mixed ? 'PETG' : 'PLA') +
        '" color="#222222" used_g="18.2" />' +
        '<filament id="3" type="PLA" color="#E63946" used_g="' +
        (mixed ? '60' : '9.5') +
        '" />' +
        '</plate></config>',
      'utf-8',
    );

    fs.writeFileSync(
      path.join(workDir, 'Metadata', 'model_settings.config'),
      '<config><object id="1"><metadata key="extruder" value="1"/>' +
        '<part id="2"><metadata key="extruder" value="2"/></part>' +
        '</object></config>',
      'utf-8',
    );

    // 20x20x20mm 闭合立方体：顶/前用槽1(#00AE42)，底/后继承 part extruder 2(#222222)，左/右用槽3(#E63946)
    const bodyModelXml =
      '<model><resources><object id="2"><mesh><vertices>' +
      '<vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/>' +
      '<vertex x="20" y="20" z="0"/><vertex x="0" y="20" z="0"/>' +
      '<vertex x="0" y="0" z="20"/><vertex x="20" y="0" z="20"/>' +
      '<vertex x="20" y="20" z="20"/><vertex x="0" y="20" z="20"/>' +
      '</vertices><triangles>' +
      // 底面 (extruder 2 -> slot 1)
      '<triangle v1="0" v2="2" v3="1"/>' +
      '<triangle v1="0" v2="3" v3="2"/>' +
      // 顶面 (paint_color="4" -> extruder 1 -> slot 0)
      '<triangle v1="4" v2="5" v3="6" paint_color="4"/>' +
      '<triangle v1="4" v2="6" v3="7" paint_color="4"/>' +
      // 前面 (slot 0)
      '<triangle v1="0" v2="1" v3="5" paint_color="4"/>' +
      '<triangle v1="0" v2="5" v3="4" paint_color="4"/>' +
      // 后面 (slot 1)
      '<triangle v1="3" v2="6" v3="2"/>' +
      '<triangle v1="3" v2="7" v3="6"/>' +
      // 左面 (paint_color="0C" -> extruder 3 -> slot 2)
      '<triangle v1="0" v2="4" v3="7" paint_color="0C"/>' +
      '<triangle v1="0" v2="7" v3="3" paint_color="0C"/>' +
      // 右面 (slot 2)
      '<triangle v1="1" v2="2" v3="6" paint_color="0C"/>' +
      '<triangle v1="1" v2="6" v3="5" paint_color="0C"/>' +
      '</triangles></mesh></object></resources></model>';

    fs.writeFileSync(path.join(workDir, '3D', 'Objects', 'body.model'), bodyModelXml, 'utf-8');
    fs.writeFileSync(
      path.join(workDir, '3D', '3dmodel.model'),
      '<model><resources><object id="1"><components>' +
        '<component p:path="/3D/Objects/body.model" objectid="2"/>' +
        '</components></object></resources><build><item objectid="1"/></build></model>',
      'utf-8',
    );

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    execFileSync('/usr/bin/zip', ['-q', '-r', outPath, '.'], { cwd: workDir, stdio: 'pipe' });
    assert.ok(fs.existsSync(outPath) && fs.statSync(outPath).size > 100, '自制 3MF 生成失败');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * 在 Electron 主进程拦截原生 dialog 与 shell，绝不弹出系统文件框，也不启动外部应用或系统设置。
 */
async function installMainProcessMocks(electronApp) {
  await electronApp.evaluate(({ dialog, shell }) => {
    const state = {
      openQueue: [],
      saveQueue: [],
      confirmations: [],
      confirmQueue: [],
      openCalls: [],
      saveCalls: [],
      shellOpenPathCalls: [],
      shellOpenExternalCalls: [],
    };
    globalThis.__qaMocks = state;

    const patch = (obj, key, fn) => {
      try {
        obj[key] = fn;
      } catch {
        Object.defineProperty(obj, key, {
          value: fn,
          configurable: true,
          writable: true,
        });
      }
    };

    patch(dialog, 'showMessageBox', async (...args) => {
      const options = args.at(-1);
      state.confirmations.push(options);
      return { response: state.confirmQueue.shift() ?? options.cancelId ?? 0, checkboxChecked: false };
    });

    patch(dialog, 'showOpenDialog', async (...args) => {
      const opts = args.length > 1 ? args[1] : args[0];
      state.openCalls.push({ title: opts?.title ?? '' });
      if (state.openQueue.length > 0) return state.openQueue.shift();
      return { canceled: true, filePaths: [] };
    });

    patch(dialog, 'showSaveDialog', async (...args) => {
      const opts = args.length > 1 ? args[1] : args[0];
      state.saveCalls.push({ title: opts?.title ?? '' });
      if (state.saveQueue.length > 0) return state.saveQueue.shift();
      return { canceled: true, filePath: undefined };
    });

    patch(shell, 'openPath', async (targetPath) => {
      state.shellOpenPathCalls.push(String(targetPath));
      return '';
    });

    patch(shell, 'openExternal', async (url) => {
      state.shellOpenExternalCalls.push(String(url));
    });
  });
}

async function queueOpenDialog(electronApp, filePaths) {
  await electronApp.evaluate((_electron, paths) => {
    globalThis.__qaMocks.openQueue.push({
      canceled: false,
      filePaths: Array.isArray(paths) ? paths : [paths],
    });
  }, filePaths);
}

async function queueSaveDialog(electronApp, filePath) {
  await electronApp.evaluate((_electron, targetPath) => {
    globalThis.__qaMocks.saveQueue.push({
      canceled: false,
      filePath: targetPath,
    });
  }, filePath);
}

async function getMockStats(electronApp) {
  return electronApp.evaluate(() => ({
    openCount: globalThis.__qaMocks.openCalls.length,
    saveCount: globalThis.__qaMocks.saveCalls.length,
    shellOpenPathCalls: [...globalThis.__qaMocks.shellOpenPathCalls],
    shellOpenExternalCallsCount: globalThis.__qaMocks.shellOpenExternalCalls.length,
  }));
}

async function clearShellOpenPathCalls(electronApp) {
  await electronApp.evaluate(() => {
    globalThis.__qaMocks.shellOpenPathCalls = [];
  });
}

/**
 * 显式校验隔离性：实际 userData 必须指向本次临时目录、绝非真实目录，且打印机配置与后台同步均为空/关闭。
 */
function seedOfflinePrinters(dir, multi = false) {
  assert.ok(fs.realpathSync(dir).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
  assert.ok(!fs.existsSync(path.join(dir, 'user-data.json')));
  require('tsx/cjs');
  const { InventoryDB } = require('../electron/db.ts');
  const config = {
    printerNo: 1,
    ip: '127.0.0.1',
    name: multi ? '工作间' : 'P2S',
    autoConnect: false,
    autoSyncToInventory: false,
    autoDeductThirdPartyOnFinish: false,
    autoCreateMissing: false,
    serial: multi ? 'OFFLINEA' : 'MOCKP2S',
    accessCode: '',
  };
  new InventoryDB(dir).updateSettings({
    printer: config,
    additionalPrinters: multi
      ? [{ ...config, ip: '127.0.0.2', serial: 'OFFLINEB', printerNo: 2, name: '模型间' }]
      : [],
  });
}

async function verifyRuntimeIsolation(electronApp, page, expectedUserDataDir, expectedOffline = false) {
  const actualUserData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  const expectedReal = fs.realpathSync(expectedUserDataDir);
  const actualReal = fs.realpathSync(actualUserData);
  const forbiddenRealDir = path.join(os.homedir(), 'Library', 'Application Support', 'bambuman');

  assert.equal(actualReal, expectedReal, '主进程实际 userData 路径与隔离临时目录不一致');
  assert.notEqual(actualReal, forbiddenRealDir, '安全校验失败：命中了用户真实数据目录');
  assert.ok(!actualReal.startsWith(forbiddenRealDir + path.sep), '安全校验失败：位于用户真实数据目录下');

  const runtimeCheck = await page.evaluate(async () => {
    if (!window.bambuApi) throw new Error('window.bambuApi 未注入');
    const [info, state, printerStatus] = await Promise.all([
      window.bambuApi.getAppInfo(),
      window.bambuApi.getState(),
      window.bambuApi.getPrinterStatus(),
    ]);
    return {
      info,
      hasPrinter: Boolean(state.settings?.printer),
      printers: [state.settings?.printer, ...(state.settings?.additionalPrinters || [])]
        .filter(Boolean)
        .map((p) => ({
          serial: p.serial,
          safe: !p.autoConnect && !p.autoSyncToInventory && !p.hasAccessCode && p.ip.startsWith('127.0.0.'),
        })),
      bgEnabled: Boolean(state.settings?.backgroundSync?.enabled),
      bgLaunchAtLogin: Boolean(state.settings?.backgroundSync?.launchAtLogin),
      printerConnectionState: printerStatus?.connectionState,
      spoolsCount: Array.isArray(state.spools) ? state.spools.length : -1,
    };
  });

  assert.equal(
    fs.realpathSync(runtimeCheck.info.dataDir),
    expectedReal,
    '渲染进程返回的 dataDir 与隔离临时目录不一致',
  );
  assert.equal(runtimeCheck.hasPrinter, expectedOffline);
  assert.deepEqual(
    runtimeCheck.printers,
    expectedOffline
      ? [
          { serial: 'OFFLINEA', safe: true },
          { serial: 'OFFLINEB', safe: true },
        ]
      : [],
  );
  assert.equal(runtimeCheck.bgEnabled, false, '后台同步必须保持关闭');
  assert.equal(runtimeCheck.bgLaunchAtLogin, false, '开机自启必须保持关闭');
  assert.equal(runtimeCheck.printerConnectionState, 'disconnected', '打印机连接状态必须为 disconnected');
  assert.ok(runtimeCheck.info.catalogBrands >= 5, '内置品牌目录数量异常');
  assert.ok(runtimeCheck.info.catalogColors >= 1000, '内置颜色目录数量异常');

  return runtimeCheck;
}

/**
 * QA_COPY 模式：读取去敏数据文件，移除打印机配置并禁用后台同步后写入全新临时 userData 目录。
 * 返回用于比对的结构化基线（绝不对外打印其明文内容）。
 */
function prepareCopyUserData(sourceFilePath, targetUserDataDir) {
  let raw;
  try {
    raw = JSON.parse(readTextRecord(sourceFilePath, 64 * 1024 * 1024, 'QA_COPY 文件过大或无效').text);
  } catch {
    throw new Error('QA_COPY 文件无法解析为合法结构');
  }
  assert.ok(raw && typeof raw === 'object', 'QA_COPY 数据根节点无效');
  assert.ok(Array.isArray(raw.spools), 'QA_COPY 文件缺少 spools 数组');

  const isV2 = raw.schemaVersion === 2 && !Array.isArray(raw.specs);
  const scrubbed = structuredClone(raw);
  if (!scrubbed.settings || typeof scrubbed.settings !== 'object') {
    scrubbed.settings = {};
  }
  delete scrubbed.settings.printer;
  delete scrubbed.settings.additionalPrinters;
  scrubbed.settings.backgroundSync = { enabled: false, launchAtLogin: false };

  fs.mkdirSync(targetUserDataDir, { recursive: true });
  const targetFileName = isV2 ? 'user-data.json' : 'bambuman-db.json';
  const targetPath = path.join(targetUserDataDir, targetFileName);
  fs.writeFileSync(targetPath, JSON.stringify(scrubbed, null, 2), { encoding: 'utf-8', mode: 0o600 });

  const list = (v) => (Array.isArray(v) ? v : []);
  const allOrigSpecs = [...list(raw.customSpecs), ...list(raw.usedSpecs), ...list(raw.specs)].filter(
    (x) => x && x.id,
  );

  const customSpecsMap = new Map();
  for (const s of allOrigSpecs) {
    if (!s.isBuiltin && !customSpecsMap.has(s.id)) customSpecsMap.set(s.id, s);
  }

  const allOrigSpecsById = new Map();
  for (const s of allOrigSpecs) {
    if (!allOrigSpecsById.has(s.id)) allOrigSpecsById.set(s.id, s);
  }

  const customBrandsMap = new Map();
  for (const b of [...list(raw.customBrands), ...list(raw.brands)]) {
    if (b && b.id && !b.isBuiltin && !customBrandsMap.has(b.id)) {
      customBrandsMap.set(b.id, b);
    }
  }

  const builtinBarcodes = {};
  if (raw.barcodes && typeof raw.barcodes === 'object') {
    for (const [specId, codes] of Object.entries(raw.barcodes)) {
      const cleaned = list(codes).filter(Boolean);
      if (cleaned.length > 0) builtinBarcodes[specId] = [...cleaned];
    }
  }
  for (const s of list(raw.specs)) {
    if (s && s.id && s.isBuiltin && Array.isArray(s.barcodes) && s.barcodes.length > 0) {
      builtinBarcodes[s.id] = [...s.barcodes];
    }
  }

  return {
    sourceFormat: isV2 ? 'v2' : 'legacy_v1',
    targetFileName,
    spools: raw.spools,
    customSpecs: Array.from(customSpecsMap.values()),
    customBrands: Array.from(customBrandsMap.values()),
    allOrigSpecsById,
    builtinBarcodes,
    scanLogs: list(raw.scanLogs),
    printDeductions: list(raw.printDeductions),
    labelMemory: list(raw.labelMemory),
    settings: scrubbed.settings,
  };
}

/**
 * QA_COPY 模式：比对原始数据基线与应用内实际数据。
 * 报错信息严格只含字段名和数量，绝不输出任何具体内容或敏感值。
 */
function compareCopyState(baseline, appState, userDataDir) {
  // 1. 磁盘持久化与旧版迁移检查
  const damagedFiles = fs.readdirSync(userDataDir).filter((f) => f.startsWith('user-data.damaged-'));
  assert.equal(damagedFiles.length, 0, '副本加载过程触发了数据损坏改名');
  const userDataPath = path.join(userDataDir, 'user-data.json');
  const record = readTextRecord(userDataPath, 64 * 1024 * 1024, '用户数据文件无效');
  const fileMode = record.mode & 0o077;
  assert.equal(fileMode, 0, 'user-data.json 权限应仅限当前用户可读写 (0600)');
  const persisted = JSON.parse(record.text);
  assert.equal(persisted.schemaVersion, 2, '磁盘用户数据 schemaVersion 应为 2');
  assert.equal(persisted.specs, undefined, '内置目录不应写入 user-data.json');
  assert.equal(Boolean(persisted.settings?.printer), false, '磁盘数据中的打印机配置必须保持移除');
  assert.equal(Boolean(persisted.settings?.backgroundSync?.enabled), false, '磁盘数据中的后台同步必须关闭');
  assert.equal(
    Boolean(persisted.settings?.backgroundSync?.launchAtLogin),
    false,
    '磁盘数据中的开机自启必须关闭',
  );
  if (baseline.sourceFormat === 'legacy_v1') {
    assert.ok(
      fs.existsSync(path.join(userDataDir, 'bambuman-db.json')),
      '旧版升级后应保留原 bambuman-db.json',
    );
  }

  // 2. Spools 逐条核对
  const appSpools = Array.isArray(appState.spools) ? appState.spools : [];
  assert.equal(
    appSpools.length,
    baseline.spools.length,
    `spools 数量不一致：期望 ${baseline.spools.length}，实际 ${appSpools.length}`,
  );
  const appSpoolById = new Map(appSpools.map((sp) => [sp.id, sp]));
  const appSpecById = new Map((appState.specs || []).map((s) => [s.id, s]));

  const spoolFields = [
    'specId',
    'status',
    'format',
    'remainingG',
    'initialWeightG',
    'location',
    'trayUuid',
    'price',
    'purchasedAt',
    'openedAt',
    'notes',
    'sample',
    'createdAt',
    'updatedAt',
  ];

  for (let i = 0; i < baseline.spools.length; i++) {
    const expected = baseline.spools[i];
    const actual = appSpoolById.get(expected.id);
    assert.ok(actual, `第 ${i + 1} 条 spool 在应用中缺失`);
    for (const field of spoolFields) {
      assert.strictEqual(actual[field], expected[field], `第 ${i + 1} 条 spool 字段 ${field} 不一致`);
    }
    assert.ok(appSpecById.has(actual.specId), `第 ${i + 1} 条 spool 关联的规格在应用中缺失`);
  }

  // 3. 用户自定义颜色 (customSpecs) 逐条核对
  const appCustomSpecs = (appState.specs || []).filter((s) => !s.isBuiltin);
  assert.equal(
    appCustomSpecs.length,
    baseline.customSpecs.length,
    `用户自定义颜色数量不一致：期望 ${baseline.customSpecs.length}，实际 ${appCustomSpecs.length}`,
  );
  const appCustomSpecById = new Map(appCustomSpecs.map((s) => [s.id, s]));
  const specFields = [
    'brandId',
    'material',
    'series',
    'colorName',
    'colorNameEn',
    'colorCode',
    'colorHex',
    'secondaryHex',
    'finish',
    'netWeightG',
    'spoolTareG',
    'amsCompatible',
  ];
  for (let i = 0; i < baseline.customSpecs.length; i++) {
    const expected = baseline.customSpecs[i];
    const actual = appCustomSpecById.get(expected.id);
    assert.ok(actual, `第 ${i + 1} 个自定义颜色在应用中缺失`);
    for (const field of specFields) {
      assert.strictEqual(actual[field], expected[field], `第 ${i + 1} 个自定义颜色字段 ${field} 不一致`);
    }
    const expCodes = Array.isArray(expected.barcodes) ? [...expected.barcodes].sort() : [];
    const actCodes = Array.isArray(actual.barcodes) ? [...actual.barcodes].sort() : [];
    assert.deepEqual(actCodes, expCodes, `第 ${i + 1} 个自定义颜色条码绑定不一致`);
  }

  // 4. 用户自定义品牌 (customBrands) 逐条核对
  const appCustomBrands = (appState.brands || []).filter((b) => !b.isBuiltin);
  assert.equal(
    appCustomBrands.length,
    baseline.customBrands.length,
    `用户自定义品牌数量不一致：期望 ${baseline.customBrands.length}，实际 ${appCustomBrands.length}`,
  );
  const appCustomBrandById = new Map(appCustomBrands.map((b) => [b.id, b]));
  for (let i = 0; i < baseline.customBrands.length; i++) {
    const expected = baseline.customBrands[i];
    const actual = appCustomBrandById.get(expected.id);
    assert.ok(actual, `第 ${i + 1} 个自定义品牌在应用中缺失`);
    for (const field of ['name', 'shortName', 'defaultSpoolTareG']) {
      assert.strictEqual(actual[field], expected[field], `第 ${i + 1} 个自定义品牌字段 ${field} 不一致`);
    }
  }

  // 5. 内置色卡条码映射核对
  let barcodeEntriesChecked = 0;
  for (const [specId, expectedCodes] of Object.entries(baseline.builtinBarcodes)) {
    const actualSpec = appSpecById.get(specId);
    assert.ok(actualSpec, `含条码绑定的内置规格 #${barcodeEntriesChecked + 1} 在应用中缺失`);
    const actualSet = new Set(actualSpec.barcodes || []);
    for (const code of expectedCodes) {
      assert.ok(actualSet.has(code), `内置规格 #${barcodeEntriesChecked + 1} 条码绑定丢失`);
    }
    barcodeEntriesChecked++;
  }

  // 6. 设置项核对（locations、阈值、扫描默认项）
  if (Array.isArray(baseline.settings.locations) && baseline.settings.locations.length > 0) {
    assert.equal(
      appState.settings.locations.length,
      baseline.settings.locations.length,
      '存放位置数量不一致',
    );
    for (let i = 0; i < baseline.settings.locations.length; i++) {
      assert.strictEqual(
        appState.settings.locations[i],
        baseline.settings.locations[i],
        `第 ${i + 1} 个存放位置不一致`,
      );
    }
  }
  if (baseline.settings.lowStockThresholdG !== undefined) {
    assert.strictEqual(
      appState.settings.lowStockThresholdG,
      baseline.settings.lowStockThresholdG,
      '低库存阈值设置不一致',
    );
  }
  if (baseline.settings.defaultScanFormat !== undefined) {
    assert.strictEqual(
      appState.settings.defaultScanFormat,
      baseline.settings.defaultScanFormat,
      '默认入库形式设置不一致',
    );
  }
  if (baseline.settings.defaultScanLocation !== undefined) {
    assert.strictEqual(
      appState.settings.defaultScanLocation,
      baseline.settings.defaultScanLocation,
      '默认入库位置设置不一致',
    );
  }

  // 7. 日志/扣重记录/标签记忆数量与 ID 一致性（注意 db.ts assemble 截断上限）
  const expectedLogs = baseline.scanLogs.slice(0, 100);
  assert.equal(
    (appState.scanLogs || []).length,
    expectedLogs.length,
    `scanLogs 数量不一致：期望 ${expectedLogs.length}，实际 ${(appState.scanLogs || []).length}`,
  );
  const expectedDeductions = baseline.printDeductions.slice(0, 50);
  assert.equal(
    (appState.printDeductions || []).length,
    expectedDeductions.length,
    `printDeductions 数量不一致：期望 ${expectedDeductions.length}，实际 ${(appState.printDeductions || []).length}`,
  );
  assert.equal(
    (appState.labelMemory || []).length,
    baseline.labelMemory.length,
    `labelMemory 数量不一致：期望 ${baseline.labelMemory.length}，实际 ${(appState.labelMemory || []).length}`,
  );

  return {
    sourceFormat: baseline.sourceFormat,
    spoolsCount: appSpools.length,
    customSpecsCount: appCustomSpecs.length,
    customBrandsCount: appCustomBrands.length,
    barcodeSpecsCount: barcodeEntriesChecked,
    labelMemoryCount: (appState.labelMemory || []).length,
  };
}

/**
 * 安全关闭 Electron 实例，避免进程悬挂。
 */
async function closeApp(electronApp) {
  if (!electronApp) return;
  let proc;
  try {
    proc = electronApp.process();
  } catch {
    proc = null;
  }
  try {
    await Promise.race([
      electronApp.close(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('关闭超时')), 8000).unref()),
    ]);
  } catch {
    try {
      if (proc && !proc.killed) proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

/**
 * 递归恢复写权限后删除临时目录（处理测试中制造的只读目录）。
 */
function safeRmDir(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  const restorePerms = (p) => {
    try {
      const st = fs.lstatSync(p);
      if (st.isDirectory()) {
        fs.chmodSync(p, 0o700);
        for (const entry of fs.readdirSync(p)) {
          restorePerms(path.join(p, entry));
        }
      } else if (!st.isSymbolicLink()) {
        fs.chmodSync(p, 0o600);
      }
    } catch {
      // best effort
    }
  };
  restorePerms(dirPath);
  fs.rmSync(dirPath, { recursive: true, force: true });
}

// 手机网页按 CSS 像素验收。macOS 可能把原生窗口裁至可用桌面高度，
// 横屏切回竖屏时直接调整网页视口，并核对应用实际看到的尺寸。
async function setPhoneViewport(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(
    ([w, h]) => window.innerWidth === w && window.innerHeight === h,
    [width, height],
    { timeout: 4000 },
  );
}

// 目标依赖 dragover 才能接收投放。按 Playwright 的拖放指引，在目标上移动两次再松手。
async function dragSpool(page, source, target) {
  await page.bringToFront();
  await source.hover();
  const events = await target.evaluateHandle((el) => {
    const seen = { dragover: false, drop: false };
    for (const type of Object.keys(seen)) {
      el.addEventListener(type, (event) => (seen[type] = event.isTrusted), { once: true });
    }
    return seen;
  });
  try {
    await page.mouse.down();
    try {
      await target.hover();
      await target.hover();
    } finally {
      await page.mouse.up();
    }
    assert.deepEqual(
      await events.jsonValue(),
      { dragover: true, drop: true },
      '目标未收到完整的原生拖放事件',
    );
  } finally {
    await events.dispose();
  }
}

module.exports = {
  dragSpool,
  setPhoneViewport,
  assertFriendlyChineseError,
  buildColoredThreeMf,
  clearShellOpenPathCalls,
  closeApp,
  seedOfflinePrinters,
  compareCopyState,
  createSanitizer,
  getMockStats,
  installMainProcessMocks,
  prepareCopyUserData,
  queueOpenDialog,
  queueSaveDialog,
  safeRmDir,
  verifyRuntimeIsolation,
};
