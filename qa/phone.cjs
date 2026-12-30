'use strict';

/**
 * BambuMan 手机端扫描页端到端验收脚本
 *
 * 运行方式（npm ci 并完成构建后）：
 *   QA_OUT=/path/to/screenshots node qa/phone.cjs
 *   APP_BIN=/path/to/BambuMan node qa/phone.cjs
 *
 * 安全约束：
 * - 强制使用独立临时 --user-data-dir，启动后严查 userData 路径，绝不触碰真实用户数据
 * - 隔离 BrowserWindow 无 preload、仅对本机回环地址放行测试证书、彻底禁止真实相机访问
 * - 不打印 token 或完整连接网址，不截含真实二维码的画面
 * - 走真实 /api/ocr 与 macOS Vision OCR，不做任何业务接口 mock
 */

const assert = require('node:assert/strict');
const { setPhoneViewport } = require('./helpers.cjs');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const APP_BIN = path.resolve(process.env.APP_BIN || require('electron'));
const QA_OUT = path.resolve(process.env.QA_OUT || path.join(os.tmpdir(), 'bambuman-qa-phone-out'));
const TEST_DIR = process.env.TEST_DIR ? path.resolve(process.env.TEST_DIR) : '';

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const OCR_TIMEOUT_MS = 30000;
const UI_TIMEOUT_MS = 15000;

let currentStep = 'bootstrap';
let sensitiveToken = '';

function redact(text) {
  let out = String(text ?? '');
  if (sensitiveToken) {
    out = out.split(sensitiveToken).join('[REDACTED_TOKEN]');
    out = out.split(encodeURIComponent(sensitiveToken)).join('[REDACTED_TOKEN]');
  }
  out = out.replace(/([?#&]token=)[^&\s'"`)]+/gi, '$1[REDACTED_TOKEN]');
  return out;
}

function log(msg) {
  console.log(`[qa:phone] ${redact(msg)}`);
}

function slugify(step) {
  return (
    String(step)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'step'
  );
}

function realpathSafe(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getUnusedLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function getDesktopState(desktopPage) {
  return desktopPage.evaluate(async () => {
    if (!window.bambuApi) throw new Error('window.bambuApi 不可用');
    return window.bambuApi.getState();
  });
}

async function waitForSpoolCount(desktopPage, expectedCount, timeoutMs = UI_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;
  while (Date.now() < deadline) {
    lastState = await getDesktopState(desktopPage);
    if (lastState.spools.length === expectedCount) {
      return lastState;
    }
    await sleep(250);
  }
  const actual = lastState ? lastState.spools.length : 'unknown';
  throw new Error(`期望库存卷数为 ${expectedCount}，实际为 ${actual}`);
}

async function renderLabelPngToFile(page, outPath, lines) {
  const dataUrl = await page.evaluate((textLines) => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 560;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 画布');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#111111';
    ctx.textBaseline = 'top';
    ctx.font =
      'bold 44px -apple-system, "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif';

    textLines.forEach((line, idx) => {
      ctx.fillText(line, 52, 48 + idx * 78);
    });

    return canvas.toDataURL('image/png');
  }, lines);

  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
  return outPath;
}

async function assertNoOverflow(page, label) {
  const report = await page.evaluate(() => {
    const vw = window.innerWidth;
    const docOverflow = document.documentElement.scrollWidth - vw;
    const offenders = [];

    const isInsideHorizontalScroller = (el) => {
      let cur = el.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const style = window.getComputedStyle(cur);
        if (
          (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
          cur.scrollWidth > cur.clientWidth + 2
        ) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const nodes = document.querySelectorAll('header, main, button, [role="dialog"], h1, h2');
    for (const el of nodes) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (isInsideHorizontalScroller(el)) continue;
      if (rect.right > vw + 4 || rect.left < -4) {
        offenders.push({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          vw,
        });
      }
    }

    return {
      vw,
      scrollWidth: document.documentElement.scrollWidth,
      docOverflow,
      offenders: offenders.slice(0, 5),
    };
  });

  assert.ok(
    report.docOverflow <= 2,
    `${label}: 页面存在水平溢出 (scrollWidth=${report.scrollWidth}, innerWidth=${report.vw})`,
  );
  assert.equal(
    report.offenders.length,
    0,
    `${label}: 存在超出屏幕宽度的可见元素: ${JSON.stringify(report.offenders)}`,
  );
}

async function takeShot(page, fileName) {
  await sleep(350);
  const dest = path.join(QA_OUT, fileName);
  await page.screenshot({ path: dest, fullPage: false });
  log(`截图已保存: ${fileName}`);
  return dest;
}

async function getAlbumFileInput(page) {
  const nonCapture = page.locator('input[type="file"]:not([capture])');
  if ((await nonCapture.count()) > 0) {
    return nonCapture.first();
  }
  const anyFile = page.locator('input[type="file"]');
  assert.ok((await anyFile.count()) > 0, '手机页未找到图片上传 input[type="file"]');
  return anyFile.first();
}

async function uploadImageAndWaitOcr(page, srcPath, tmpDir, tag) {
  // 每次复制为独立文件名，确保重复上传同张图时浏览器必定触发 input change 事件
  const copyPath = path.join(tmpDir, `${tag}-${Date.now()}.png`);
  fs.copyFileSync(srcPath, copyPath);

  const fileInput = await getAlbumFileInput(page);
  const ocrResponsePromise = page.waitForResponse(
    (res) => res.url().includes('/api/ocr') && res.request().method() === 'POST',
    { timeout: OCR_TIMEOUT_MS },
  );

  await fileInput.setInputFiles(copyPath);
  const res = await ocrResponsePromise;
  assert.equal(res.status(), 200, `/api/ocr 返回异常状态码: ${res.status()}`);
  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  log(`OCR 响应 (${tag}): status=${body?.status ?? 'unknown'}`);
  return body;
}

async function waitForConfirmDialog(page) {
  const dialog = page.locator('[role="dialog"]').last();
  await dialog.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  return dialog;
}

const WEIGHT_INPUT_SELECTOR = 'input[aria-label="自定义净重克数"]';

async function findWeightInputInDialog(dialog) {
  const inp = dialog.locator(WEIGHT_INPUT_SELECTOR);
  assert.equal(await inp.count(), 1, `期望唯一净重输入框 (${WEIGHT_INPUT_SELECTOR})`);
  await inp.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  return inp;
}

async function editWeightOrColorInDialog(dialog) {
  // 优先尝试点击 500g / 0.5kg 快捷按钮
  const weightBtn = dialog
    .locator('button')
    .filter({ hasText: /^(500\s*[g克]|0\.5\s*kg)$/i })
    .first();
  if ((await weightBtn.count()) > 0 && (await weightBtn.isVisible())) {
    await weightBtn.click();
    return { kind: 'weight', expectedWeightG: 500 };
  }

  // 后备：使用唯一精确选择器定位净重输入框
  const weightInp = dialog.locator(WEIGHT_INPUT_SELECTOR);
  if ((await weightInp.count()) === 1 && (await weightInp.isVisible())) {
    await weightInp.fill('500');
    return { kind: 'weight', expectedWeightG: 500 };
  }

  // 兜底：修改颜色名称（当前值为“黑色”的输入框）
  const inputs = dialog.locator('input');
  const inputCount = await inputs.count();
  for (let i = 0; i < inputCount; i++) {
    const inp = inputs.nth(i);
    if (!(await inp.isVisible())) continue;
    const val = await inp.inputValue().catch(() => '');
    if (val.trim() === '黑色' || /black/i.test(val)) {
      await inp.fill('深空灰');
      return { kind: 'color', expectedColorName: '深空灰' };
    }
  }

  // 再兜底：点选目录里一个非“黑色”的颜色选项按钮
  const altColorBtn = dialog
    .locator('button')
    .filter({ hasText: /白色|灰色|红色|蓝色|绿色|黄色|橙色/ })
    .first();
  if ((await altColorBtn.count()) > 0 && (await altColorBtn.isVisible())) {
    const picked = (await altColorBtn.innerText()).trim();
    await altColorBtn.click();
    return { kind: 'color', expectedColorName: picked };
  }

  throw new Error('在“改一下”抽屉中未找到可修改的净重(500g)或颜色控件');
}

async function runRealPhotoAcceptance({ phonePage, desktopPage, tmpAssetsDir, setStep }) {
  const resolveTestImage = (fileName) => {
    const fullPath = path.join(TEST_DIR, fileName);
    assert.ok(fs.existsSync(fullPath), `实拍模式缺少测试图片: ${fileName}`);
    return fullPath;
  };

  const bTablePath = resolveTestImage('b-table.png');
  const qLabelPath = resolveTestImage('q-label.png');
  const qBodyPath = resolveTestImage('q-body.png');
  const bWeakPath = resolveTestImage('b-weak.png');

  log('检测到 TEST_DIR，切换为实拍验收路径...');

  // 1) b-table.png：仅拓竹参数表 -> PLA Basic 圣诞绿 10502 1000g 直接入一卷
  setStep('real-01-b-table');
  log('实拍步骤 1/4：上传 b-table.png，验证拓竹参数表直接入库...');
  const bTableOcr = await uploadImageAndWaitOcr(phonePage, bTablePath, tmpAssetsDir, 'real-b-table');
  assert.equal(
    bTableOcr?.status,
    'added',
    `b-table.png 应直接入库，实际返回 status=${bTableOcr?.status ?? 'unknown'}`,
  );
  await phonePage.getByText('已入库').first().waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });

  const stateAfterBTable = await waitForSpoolCount(desktopPage, 1);
  const bTableSpool = stateAfterBTable.spools[0];
  const bTableSpec = stateAfterBTable.specs.find((s) => s.id === bTableSpool.specId);
  assert.ok(bTableSpec, 'b-table.png 入库后应能查到对应规格');
  assert.equal(
    bTableSpool.specId,
    'bambu-10502',
    `b-table.png 入库 specId 应为 bambu-10502，实际为 ${bTableSpool.specId}`,
  );
  assert.match(
    bTableSpec.series || '',
    /PLA\s*Basic/i,
    `b-table.png 系列应为 PLA Basic，实际为 ${bTableSpec.series}`,
  );
  assert.match(
    bTableSpec.colorName || '',
    /圣诞绿/,
    `b-table.png 颜色应为圣诞绿，实际为 ${bTableSpec.colorName}`,
  );
  assert.equal(
    bTableSpool.initialWeightG,
    1000,
    `b-table.png 净重应为 1000g，实际为 ${bTableSpool.initialWeightG}`,
  );
  assert.equal(
    bTableSpool.remainingG,
    1000,
    `b-table.png 剩余重量应为 1000g，实际为 ${bTableSpool.remainingG}`,
  );
  await assertNoOverflow(phonePage, '实拍 b-table 入库结果');
  await takeShot(phonePage, 'real-01-b-table-added.png');
  log('断言通过 (b-table): specId=bambu-10502, PLA Basic 圣诞绿 1000g, totalSpools=1');

  // 2) q-label.png：七竹整签 -> 首次确认抽屉预填七竹、PETG Basic、哑光大理石、1000g -> 直接点击确认上架
  setStep('real-02-q-label-confirm');
  log('实拍步骤 2/4：上传 q-label.png，验证首次确认抽屉预填并确认入库...');
  const qLabelOcr = await uploadImageAndWaitOcr(phonePage, qLabelPath, tmpAssetsDir, 'real-q-label');
  assert.equal(
    qLabelOcr?.status,
    'third_party_draft',
    `q-label.png 首次扫描应进入确认抽屉 (third_party_draft)，实际返回 status=${qLabelOcr?.status ?? 'unknown'}`,
  );

  const confirmBtn = phonePage.getByRole('button', { name: /入库，扫下一个/ });
  await confirmBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  const confirmDialog = await waitForConfirmDialog(phonePage);

  const brandInput = confirmDialog.locator('#confirm-brand-input');
  const seriesInput = confirmDialog.locator('#confirm-series-input');
  const colorInput = confirmDialog.locator('#confirm-color-input');
  const weightInput = await findWeightInputInDialog(confirmDialog);

  const prefilledBrand = (await brandInput.inputValue()).trim();
  const prefilledSeries = (await seriesInput.inputValue()).trim();
  const prefilledColor = (await colorInput.inputValue()).trim();
  const prefilledWeight = (await weightInput.inputValue()).trim();

  assert.match(prefilledBrand, /七竹/, `确认抽屉品牌应预填七竹，实际为 ${prefilledBrand}`);
  assert.match(prefilledSeries, /PETG\s*Basic/i, `确认抽屉系列应预填 PETG Basic，实际为 ${prefilledSeries}`);
  assert.match(prefilledColor, /哑光大理石/, `确认抽屉颜色应预填哑光大理石，实际为 ${prefilledColor}`);
  assert.equal(prefilledWeight, '1000', `确认抽屉净重应预填 1000，实际为 ${prefilledWeight}`);

  const stateBeforeQConfirm = await getDesktopState(desktopPage);
  assert.equal(stateBeforeQConfirm.spools.length, 1, 'q-label.png 点击确认前不应提前入库');

  await assertNoOverflow(phonePage, '实拍 q-label 确认抽屉');
  await takeShot(phonePage, 'real-02-q-label-confirm.png');

  const confirmRespPromise = phonePage.waitForResponse(
    (res) => res.url().includes('/api/confirm') && res.request().method() === 'POST',
    { timeout: UI_TIMEOUT_MS },
  );
  await confirmBtn.click();
  const confirmResp = await confirmRespPromise;
  assert.equal(confirmResp.status(), 200, `/api/confirm 返回异常: ${confirmResp.status()}`);
  await confirmDialog.waitFor({ state: 'hidden', timeout: UI_TIMEOUT_MS });

  const stateAfterQLabel = await waitForSpoolCount(desktopPage, 2);
  const idsAfterBTable = new Set(stateAfterBTable.spools.map((s) => s.id));
  const qLabelSpool = stateAfterQLabel.spools.find((s) => !idsAfterBTable.has(s.id));
  assert.ok(qLabelSpool, 'q-label.png 确认后应新增一卷库存');
  const qLabelSpec = stateAfterQLabel.specs.find((s) => s.id === qLabelSpool.specId);
  assert.ok(qLabelSpec, 'q-label.png 确认后应能查到对应规格');
  assert.equal(qLabelSpec.colorCode, '040', '确认后保留厂商色号');
  assert.match(
    qLabelSpec.series || '',
    /PETG\s*Basic/i,
    `q-label.png 入库系列应为 PETG Basic，实际为 ${qLabelSpec.series}`,
  );
  assert.match(
    qLabelSpec.colorName || '',
    /哑光大理石/,
    `q-label.png 入库颜色应为哑光大理石，实际为 ${qLabelSpec.colorName}`,
  );
  assert.equal(
    qLabelSpool.initialWeightG,
    1000,
    `q-label.png 入库净重应为 1000g，实际为 ${qLabelSpool.initialWeightG}`,
  );
  log('断言通过 (q-label): 预填七竹 / PETG Basic / 哑光大理石 / 1000g，确认上架成功, totalSpools=2');

  // 3) q-body.png：七竹局部（无品牌和材料首行）-> 命中同款并自动入库，核对桌面库存
  setStep('real-03-q-body-match');
  log('实拍步骤 3/4：上传 q-body.png，验证局部标签命中同款并核对桌面库存...');
  const qBodyOcr = await uploadImageAndWaitOcr(phonePage, qBodyPath, tmpAssetsDir, 'real-q-body');
  assert.equal(
    qBodyOcr?.status,
    'added',
    `q-body.png 应命中同款直接入库，实际返回 status=${qBodyOcr?.status ?? 'unknown'}`,
  );
  await phonePage.getByText('已入库').first().waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });

  const stateAfterQBody = await waitForSpoolCount(desktopPage, 3);
  const idsAfterQLabel = new Set(stateAfterQLabel.spools.map((s) => s.id));
  const qBodySpool = stateAfterQBody.spools.find((s) => !idsAfterQLabel.has(s.id));
  assert.ok(qBodySpool, 'q-body.png 应新增一卷库存');
  assert.equal(
    qBodySpool.specId,
    qLabelSpool.specId,
    `q-body.png 应命中与 q-label.png 相同的 specId (${qLabelSpool.specId})，实际为 ${qBodySpool.specId}`,
  );
  assert.equal(
    qBodySpool.initialWeightG,
    1000,
    `q-body.png 入库净重应为 1000g，实际为 ${qBodySpool.initialWeightG}`,
  );
  assert.equal(qBodyOcr.matchReason, 'memory', '应命中刚确认的七竹记忆');
  const sameSpecCount = stateAfterQBody.spools.filter((s) => s.specId === qLabelSpool.specId).length;
  assert.equal(sameSpecCount, 2, `桌面库存中同款七竹卷数应为 2，实际为 ${sameSpecCount}`);
  await assertNoOverflow(phonePage, '实拍 q-body 命中同款');
  await takeShot(phonePage, 'real-03-q-body-matched.png');
  log(
    `断言通过 (q-body): 命中同款 (同款卷数=${sameSpecCount}, matchReason=${qBodyOcr?.matchReason ?? 'unknown'}), totalSpools=3`,
  );

  // 4) b-weak.png：仅直径温度净重 -> 不应新增入库
  setStep('real-04-b-weak-no-add');
  log('实拍步骤 4/4：上传 b-weak.png，验证弱信息标签不会新增入库...');
  const bWeakOcr = await uploadImageAndWaitOcr(phonePage, bWeakPath, tmpAssetsDir, 'real-b-weak');
  assert.notEqual(
    bWeakOcr?.status,
    'added',
    `b-weak.png 仅含直径温度净重，不应直接入库 (status=${bWeakOcr?.status ?? 'unknown'})`,
  );
  await sleep(500);
  const stateAfterBWeak = await getDesktopState(desktopPage);
  assert.equal(
    stateAfterBWeak.spools.length,
    3,
    `b-weak.png 不应新增库存，期望 3 卷，实际为 ${stateAfterBWeak.spools.length}`,
  );
  await assertNoOverflow(phonePage, '实拍 b-weak 不入库');
  await phonePage
    .getByText('请拍清耗材编码', { exact: true })
    .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  await takeShot(phonePage, 'real-04-b-weak-no-add.png');
  log(`断言通过 (b-weak): status=${bWeakOcr?.status ?? 'unknown'}, 未新增入库, totalSpools=3`);
}

async function run() {
  assert.ok(fs.existsSync(APP_BIN), `未找到可执行文件: ${APP_BIN}（可通过 APP_BIN 环境变量指定）`);

  fs.mkdirSync(QA_OUT, { recursive: true });
  const tmpUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-phone-ud-'));
  const tmpAssetsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-phone-img-'));
  const realHomeUserData = realpathSafe(
    path.join(os.homedir(), 'Library', 'Application Support', 'bambuman'),
  );
  const expectedUserData = realpathSafe(tmpUserDataDir);

  let electronApp = null;
  let phonePage = null;

  try {
    // ------------------------------------------------------------------
    // 0) 启动打包应用（隔离 userData）并严格校验 userData
    // ------------------------------------------------------------------
    currentStep = 'launch-electron';
    log('启动测试 Electron 实例（独立临时 userData）...');
    if (process.env.FEED_CASES || process.env.RETURN_CASES)
      require('./helpers.cjs').seedOfflinePrinters(tmpUserDataDir);
    electronApp = await _electron.launch({
      executablePath: APP_BIN,
      timeout: process.env.APP_BIN ? 120000 : 30000,
      args: [
        ...(process.env.APP_BIN ? [] : [process.cwd()]),
        `--user-data-dir=${tmpUserDataDir}`,
        '--mute-audio',
      ],
    });

    const actualMainUserData = realpathSafe(await electronApp.evaluate(({ app }) => app.getPath('userData')));
    assert.equal(
      actualMainUserData,
      expectedUserData,
      `主进程 userData 隔离校验失败: ${actualMainUserData} !== ${expectedUserData}`,
    );
    assert.notEqual(actualMainUserData, realHomeUserData, '严重安全错误：主进程指向了真实用户数据目录！');
    assert.ok(
      !actualMainUserData.includes('Application Support'),
      `严重安全错误：userData 不应位于 Application Support: ${actualMainUserData}`,
    );

    const desktopPage = await electronApp.firstWindow();
    await desktopPage.waitForLoadState('domcontentloaded');
    await desktopPage.waitForFunction(() => Boolean(window.bambuApi), { timeout: UI_TIMEOUT_MS });

    const appInfo = await desktopPage.evaluate(() => window.bambuApi.getAppInfo());
    assert.equal(
      realpathSafe(appInfo.dataDir),
      expectedUserData,
      `Renderer getAppInfo().dataDir 校验失败: ${appInfo.dataDir}`,
    );

    const initState = await getDesktopState(desktopPage);
    assert.equal(initState.spools.length, 0, '全新用户目录初始库存应为 0');
    log('userData 隔离校验通过，初始库存为 0。');

    // ------------------------------------------------------------------
    // 1) 通过桌面 startCompanion() 启动局域网服务，打开隔离手机窗口
    // ------------------------------------------------------------------
    currentStep = 'start-companion-and-open-phone-window';
    const companion = await desktopPage.evaluate(() => window.bambuApi.startCompanion());
    assert.equal(companion.running, true, '伴侣服务未能启动');
    assert.ok(companion.url && companion.token, '伴侣服务未返回有效地址或凭证');
    sensitiveToken = companion.token;

    const parsedCompanionUrl = new URL(companion.url);
    const companionPort = Number(parsedCompanionUrl.port || companion.port);
    const loopbackOrigin = `${parsedCompanionUrl.protocol}//127.0.0.1:${companionPort}`;
    const phoneUrl = `${loopbackOrigin}${parsedCompanionUrl.pathname}${parsedCompanionUrl.search}${parsedCompanionUrl.hash}`;
    assert.ok(parsedCompanionUrl.hash && !parsedCompanionUrl.search);
    assert.match(companion.certificateFingerprint, /^([A-F\d]{2}:){31}[A-F\d]{2}$/);
    log(`伴侣服务已启动（${parsedCompanionUrl.protocol}//127.0.0.1:${companionPort}，token 已隐藏）`);

    const phonePagePromise = electronApp.waitForEvent('window', (p) => p !== desktopPage);
    await electronApp.evaluate(
      async ({ BrowserWindow, session }, opts) => {
        const ses = session.fromPartition(opts.partition, { cache: false });

        // 仅允许该隔离会话访问本机回环地址的测试证书
        ses.setCertificateVerifyProc((request, callback) => {
          const host = String(request.hostname || '').toLowerCase();
          if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
            callback(0);
          } else {
            callback(-2);
          }
        });

        // 彻底禁止真实相机等系统权限请求
        ses.setPermissionRequestHandler((_wc, _permission, callback) => {
          callback(false);
        });
        ses.setPermissionCheckHandler(() => false);

        const win = new BrowserWindow({
          width: opts.width,
          height: opts.height,
          useContentSize: true,
          frame: false,
          resizable: false,
          show: true,
          backgroundColor: '#0c0d0f',
          webPreferences: {
            session: ses,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
          },
        });
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        await win.loadURL('about:blank');
      },
      {
        partition: `qa-phone-isolated-${Date.now()}`,
        width: PHONE_WIDTH,
        height: PHONE_HEIGHT,
      },
    );

    phonePage = await phonePagePromise;
    await phonePage.waitForLoadState('domcontentloaded');
    await setPhoneViewport(phonePage, PHONE_WIDTH, PHONE_HEIGHT);

    // 在导航到手机页前注入：
    // 1. 强制拒绝 getUserMedia（绝不触发真实摄像头，同时支持测试相机拒绝指引）
    // 2. 仅在本测试窗口内提供可控的 WebSocket 断线模拟钩子（指向本地未监听端口）
    await phonePage.addInitScript(() => {
      const deniedGetUserMedia = () =>
        Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));

      try {
        const mediaDevicesProxy = {
          getUserMedia: deniedGetUserMedia,
          enumerateDevices: () => Promise.resolve([]),
        };
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          get: () => mediaDevicesProxy,
        });
      } catch {
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = deniedGetUserMedia;
        }
      }

      const NativeWebSocket = window.WebSocket;
      const tracked = [];
      window.__qaWsControl = {
        disconnectPort: 0,
        forceDisconnect(port) {
          this.disconnectPort = port;
          for (const ws of tracked.slice()) {
            try {
              if (ws.readyState === NativeWebSocket.OPEN || ws.readyState === NativeWebSocket.CONNECTING) {
                ws.close(3000, 'qa-simulated-disconnect');
              }
            } catch {
              // ignore
            }
          }
        },
        restore() {
          this.disconnectPort = 0;
        },
      };

      function WrappedWebSocket(url, protocols) {
        let targetUrl = url;
        if (window.__qaWsControl.disconnectPort > 0) {
          targetUrl = `wss://127.0.0.1:${window.__qaWsControl.disconnectPort}/ws`;
        }
        const ws =
          protocols !== undefined
            ? new NativeWebSocket(targetUrl, protocols)
            : new NativeWebSocket(targetUrl);
        tracked.push(ws);
        ws.addEventListener('close', () => {
          const idx = tracked.indexOf(ws);
          if (idx >= 0) tracked.splice(idx, 1);
        });
        return ws;
      }
      WrappedWebSocket.prototype = NativeWebSocket.prototype;
      WrappedWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
      WrappedWebSocket.OPEN = NativeWebSocket.OPEN;
      WrappedWebSocket.CLOSING = NativeWebSocket.CLOSING;
      WrappedWebSocket.CLOSED = NativeWebSocket.CLOSED;
      window.WebSocket = WrappedWebSocket;
    });

    // ------------------------------------------------------------------
    // 2) 初始页面验收
    // ------------------------------------------------------------------
    currentStep = '01-initial';
    await phonePage.goto(phoneUrl, { waitUntil: 'domcontentloaded' });
    await phonePage.getByText('已连接').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await sleep(300);

    const dims = await phonePage.evaluate(() => ({
      w: window.innerWidth,
      h: window.innerHeight,
    }));
    assert.equal(dims.w, PHONE_WIDTH, `手机窗口宽度应为 ${PHONE_WIDTH}，实际为 ${dims.w}`);
    assert.equal(dims.h, PHONE_HEIGHT, `手机窗口高度应为 ${PHONE_HEIGHT}，实际为 ${dims.h}`);
    await assertNoOverflow(phonePage, '初始页');
    await takeShot(phonePage, '01-initial.png');

    if (process.env.RETURN_CASES) {
      currentStep = 'return-location';
      await require('./return-location.cjs')({
        phonePage,
        desktopPage,
        takeShot,
        getDesktopState,
        assertNoOverflow,
      });
      return;
    }
    if (process.env.FEED_CASES) {
      currentStep = 'feed';
      await require('./feeds.cjs')({
        phonePage,
        desktopPage,
        electronApp,
        takeShot,
        getDesktopState,
        waitForSpoolCount,
        assertNoOverflow,
      });
      return;
    }
    if (process.env.LABEL_CASES) {
      for (const [tag, lines, expected] of [
        ['g021', ['彩多屋 CaiLab', 'PETG', 'Color Code: G021', 'Net Weight: 1 kg'], 'G021'],
        [
          'four',
          ['品牌: 样本厂牌', 'PLA', '颜色: 蓝色', '色号: 0007', '线径: 2.85 mm', '净重: 750g'],
          '0007',
        ],
        ['batch', ['SUNLU', 'PLA+', 'Color: Black', 'Batch: 10502', 'Net Weight: 1kg'], ''],
      ]) {
        currentStep = 'label-' + tag;
        const file = await renderLabelPngToFile(phonePage, path.join(tmpAssetsDir, tag + '.png'), lines);
        const body = await uploadImageAndWaitOcr(phonePage, file, tmpAssetsDir, tag);
        assert.equal(body.status, 'third_party_draft');
        const dialog = await waitForConfirmDialog(phonePage);
        await sleep(350);
        await takeShot(phonePage, tag + '.png');
        const val = await dialog.getByLabel('厂商色号').inputValue({ timeout: 3000 });
        assert.equal(val, expected);
        if (tag === 'four') assert.equal(await dialog.locator('#diameter').inputValue(), '2.85');
        await phonePage.getByRole('button', { name: '跳过' }).last().click();
        await dialog.waitFor({ state: 'hidden', timeout: 3500 });
      }
      assert.equal((await getDesktopState(desktopPage)).spools.length, 0);
      console.log('LABEL CASES PASS');
      return;
    }
    if (process.env.FORMAT) {
      currentStep = 'format';
      await require('./format.cjs')({
        phonePage,
        desktopPage,
        takeShot,
        getDesktopState,
        waitForSpoolCount,
        assertNoOverflow,
      });
      return;
    }
    if (process.env.QUICK) {
      currentStep = 'quick';
      await require('./quick.cjs')({
        phonePage,
        desktopPage,
        takeShot,
        getDesktopState,
        waitForSpoolCount,
        assertNoOverflow,
      });
      return;
    }
    if (process.env.MULTI) {
      currentStep = 'multi-brand';
      await require('./manual.cjs')({
        phonePage,
        desktopPage,
        takeShot,
        getDesktopState,
        waitForSpoolCount,
        assertNoOverflow,
      });
      return;
    }
    if (TEST_DIR) {
      await runRealPhotoAcceptance({
        phonePage,
        desktopPage,
        tmpAssetsDir,
        setStep: (step) => {
          currentStep = step;
        },
      });
      log(`实拍验收路径全部通过！截图输出目录: ${QA_OUT}`);
      return;
    }

    // 在画布上生成测试用的合成耗材标签 PNG（过真实 /api/ocr 和真 Vision）
    const bambuLabelPng = await renderLabelPngToFile(phonePage, path.join(tmpAssetsDir, 'bambu-10501.png'), [
      'Bambu Lab',
      'PLA Basic',
      'Bambu Green',
      '10501',
      'Filament Refill',
      '1kg',
    ]);
    const sunluLabelPng = await renderLabelPngToFile(
      phonePage,
      path.join(tmpAssetsDir, 'sunlu-pla-plus-2-black.png'),
      [
        'SUNLU 三绿',
        'PLA+ 2.0',
        '颜色 Color: 黑色 Black',
        '净重 Net Weight: 1kg',
        '毛重 Gross Weight: 1.3kg',
        '205-230C',
      ],
    );

    // ------------------------------------------------------------------
    // 3) 拓竹入库
    // ------------------------------------------------------------------
    currentStep = '02-bambu-added';
    log('步骤：拓竹标签入库...');
    const bambuOcr = await uploadImageAndWaitOcr(phonePage, bambuLabelPng, tmpAssetsDir, 'bambu');
    assert.equal(bambuOcr?.status, 'added', `拓竹标签应直接入库，实际返回: ${bambuOcr?.status}`);

    await phonePage.getByText('已入库').first().waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const stateAfterBambu = await waitForSpoolCount(desktopPage, 1);
    assert.equal(stateAfterBambu.spools[0].specId, 'bambu-10501', '拓竹入库 specId 应为 bambu-10501');
    assert.equal(stateAfterBambu.spools[0].format, 'refill', '拓竹标签含 Refill，应识别为补充装');
    await assertNoOverflow(phonePage, '拓竹入库结果');
    await takeShot(phonePage, '02-bambu-added.png');

    // ------------------------------------------------------------------
    // 4) 三绿 PLA+ 2.0 黑色 第三方确认抽屉（截图 confirm.png）
    // ------------------------------------------------------------------
    currentStep = '03-third-party-confirm-drawer';
    log('步骤：三绿 PLA+ 2.0 黑色 第三方首次扫描 -> 确认抽屉...');
    const sunluFirstOcr = await uploadImageAndWaitOcr(phonePage, sunluLabelPng, tmpAssetsDir, 'sunlu-first');
    assert.equal(
      sunluFirstOcr?.status,
      'third_party_draft',
      `首次扫三绿应返回 third_party_draft，实际返回: ${sunluFirstOcr?.status}`,
    );

    const confirmBtn = phonePage.getByRole('button', { name: /入库，扫下一个/ });
    await confirmBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const confirmDialog = await waitForConfirmDialog(phonePage);
    const confirmText = await confirmDialog.innerText();
    assert.match(confirmText, /三绿|SUNLU/i, `确认抽屉应预填三绿品牌，当前文字: ${confirmText}`);
    assert.match(confirmText, /PLA\+/i, `确认抽屉应预填 PLA+ 系列，当前文字: ${confirmText}`);
    assert.match(confirmText, /黑/, `确认抽屉应预填黑色，当前文字: ${confirmText}`);

    // 尚未点击确认，库存仍应为 1
    const stateBeforeConfirm = await getDesktopState(desktopPage);
    assert.equal(stateBeforeConfirm.spools.length, 1, '确认前不应提前入库');

    await assertNoOverflow(phonePage, '第三方确认抽屉');
    await takeShot(phonePage, 'confirm.png');

    // ------------------------------------------------------------------
    // 4b) 净重填 1 尝试入库 -> 显示中文提示且不入库（截图 weight-error.png）-> 改回 1000g
    // ------------------------------------------------------------------
    currentStep = '03b-confirm-weight-error';
    log('步骤：第三方确认抽屉净重填 1 尝试入库，校验中文提示且不入库...');
    const weightInput = await findWeightInputInDialog(confirmDialog);
    const originalWeight = (await weightInput.inputValue()).trim();
    assert.equal(originalWeight, '1000', `净重输入框原值应为 1000，实际为 ${originalWeight}`);
    await weightInput.fill('1');
    await confirmBtn.click();

    const weightAlert = confirmDialog
      .locator('[role="alert"]')
      .filter({ hasText: '净重请填写 50 到 10000 之间的整数（克）' });
    await weightAlert.first().waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    assert.equal(await confirmDialog.isVisible(), true, '净重无效时确认抽屉不应关闭');
    const stateAfterInvalidWeight = await getDesktopState(desktopPage);
    assert.equal(stateAfterInvalidWeight.spools.length, 1, '净重为 1 时不应入库');
    await assertNoOverflow(phonePage, '净重无效提示');
    await takeShot(phonePage, 'weight-error.png');

    await weightInput.fill('1000');

    // ------------------------------------------------------------------
    // 5) 点击“入库，扫下一个”
    // ------------------------------------------------------------------
    currentStep = '04-third-party-confirmed';
    log('步骤：点击“入库，扫下一个”...');
    const confirmRespPromise = phonePage.waitForResponse(
      (res) => res.url().includes('/api/confirm') && res.request().method() === 'POST',
      { timeout: UI_TIMEOUT_MS },
    );
    await confirmBtn.click();
    const confirmResp = await confirmRespPromise;
    assert.equal(confirmResp.status(), 200, `/api/confirm 返回异常: ${confirmResp.status()}`);

    await confirmDialog.waitFor({ state: 'hidden', timeout: UI_TIMEOUT_MS });
    const stateAfterConfirm = await waitForSpoolCount(desktopPage, 2);
    const prevIdsAfterBambu = new Set(stateAfterBambu.spools.map((s) => s.id));
    const addedSunluSpool =
      stateAfterConfirm.spools.find((s) => !prevIdsAfterBambu.has(s.id)) || stateAfterConfirm.spools[0];
    const sunluSpec = stateAfterConfirm.specs.find((s) => s.id === addedSunluSpool.specId);
    assert.ok(sunluSpec, '应能查到新入库的三绿规格');
    assert.equal(sunluSpec.brandId, 'sunlu', `新入库品牌应为 sunlu，实际为 ${sunluSpec.brandId}`);
    assert.match(sunluSpec.colorName, /黑/, `新入库颜色应仍为黑色，实际为 ${sunluSpec.colorName}`);
    await assertNoOverflow(phonePage, '三绿确认入库后');
    await takeShot(phonePage, '04-third-party-confirmed.png');

    // ------------------------------------------------------------------
    // 6) 同张再选自动入库（记忆命中）
    // ------------------------------------------------------------------
    currentStep = '05-auto-added-memory';
    log('步骤：同张三绿图片再选 -> 记忆自动入库...');
    const sunluSecondOcr = await uploadImageAndWaitOcr(
      phonePage,
      sunluLabelPng,
      tmpAssetsDir,
      'sunlu-second',
    );
    assert.equal(
      sunluSecondOcr?.status,
      'added',
      `已记住的三绿标签再扫应自动入库，实际返回: ${sunluSecondOcr?.status}`,
    );
    assert.equal(
      sunluSecondOcr?.matchReason,
      'memory',
      `自动入库 matchReason 应为 memory，实际为: ${sunluSecondOcr?.matchReason}`,
    );

    await waitForSpoolCount(desktopPage, 3);
    await phonePage
      .getByRole('button', { name: /改一下/ })
      .first()
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await phonePage
      .getByRole('button', { name: /撤销/ })
      .first()
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await assertNoOverflow(phonePage, '记忆自动入库');
    await takeShot(phonePage, '05-auto-added-memory.png');

    // ------------------------------------------------------------------
    // 7) 撤销
    // ------------------------------------------------------------------
    currentStep = '06-undo';
    log('步骤：点击撤销...');
    const undoRespPromise = phonePage.waitForResponse(
      (res) => res.url().includes('/api/undo') && res.request().method() === 'POST',
      { timeout: UI_TIMEOUT_MS },
    );
    await phonePage.getByRole('button', { name: /撤销/ }).first().click();
    const undoResp = await undoRespPromise;
    assert.equal(undoResp.status(), 200, `/api/undo 返回异常: ${undoResp.status()}`);

    await phonePage
      .getByText(/已撤销/)
      .first()
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const stateAfterUndo = await waitForSpoolCount(desktopPage, 2);
    await assertNoOverflow(phonePage, '撤销后');
    await takeShot(phonePage, '06-undone.png');

    // ------------------------------------------------------------------
    // 8) 再扫 -> 改一下（改净重为 500g 或改品色，验证替换且不重复）
    // ------------------------------------------------------------------
    currentStep = '07-rescan-and-edit';
    log('步骤：再扫同张三绿 -> 点“改一下”修改净重/品色并验证替换不重复...');
    const sunluThirdOcr = await uploadImageAndWaitOcr(phonePage, sunluLabelPng, tmpAssetsDir, 'sunlu-third');
    assert.equal(sunluThirdOcr?.status, 'added', `再扫应自动入库，实际返回: ${sunluThirdOcr?.status}`);
    const stateBeforeEdit = await waitForSpoolCount(desktopPage, 3);
    const idsBeforeThird = new Set(stateAfterUndo.spools.map((s) => s.id));
    const autoAddedSpool =
      stateBeforeEdit.spools.find((s) => !idsBeforeThird.has(s.id)) || stateBeforeEdit.spools[0];
    const autoAddedSpoolId = autoAddedSpool.id;

    const editBtn = phonePage.getByRole('button', { name: /改一下/ }).first();
    await editBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await editBtn.click();

    const editDialog = await waitForConfirmDialog(phonePage);
    await sleep(250);
    await assertNoOverflow(phonePage, '改一下抽屉');
    await takeShot(phonePage, '07-edit-drawer.png');

    const editChange = await editWeightOrColorInDialog(editDialog);
    log(`在“改一下”抽屉中执行修改: ${JSON.stringify(editChange)}`);

    const saveEditBtn = editDialog
      .locator('button')
      .filter({ hasText: /保存|确认修改|更新|入库，扫下一个|确认入库/ })
      .first();
    await saveEditBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });

    const editConfirmPromise = phonePage.waitForResponse(
      (res) => res.url().includes('/api/confirm') && res.request().method() === 'POST',
      { timeout: UI_TIMEOUT_MS },
    );
    await saveEditBtn.click();
    const editConfirmResp = await editConfirmPromise;
    assert.equal(
      editConfirmResp.status(),
      200,
      `改一下保存 /api/confirm 返回异常: ${editConfirmResp.status()}`,
    );
    await editDialog.waitFor({ state: 'hidden', timeout: UI_TIMEOUT_MS });

    // 断言替换且不重复：总卷数依然是 3（原自动入库的 spool 被替换掉）
    const stateAfterEdit = await waitForSpoolCount(desktopPage, 3);
    assert.ok(
      !stateAfterEdit.spools.some((s) => s.id === autoAddedSpoolId),
      '原自动入库记录应被替换删除，不应重复留存',
    );
    const replacedSpool =
      stateAfterEdit.spools.find((s) => !idsBeforeThird.has(s.id)) || stateAfterEdit.spools[0];
    if (editChange.kind === 'weight') {
      assert.equal(
        replacedSpool.initialWeightG,
        500,
        `修改净重后新卷 initialWeightG 应为 500，实际为 ${replacedSpool.initialWeightG}`,
      );
      assert.equal(
        replacedSpool.remainingG,
        500,
        `修改净重后新卷 remainingG 应为 500，实际为 ${replacedSpool.remainingG}`,
      );
    } else if (editChange.kind === 'color') {
      const replacedSpec = stateAfterEdit.specs.find((s) => s.id === replacedSpool.specId);
      assert.ok(replacedSpec, '替换后应能找到对应规格');
      assert.notEqual(replacedSpec.colorName, '黑色', '修改品色后颜色名应已更新');
    }
    await assertNoOverflow(phonePage, '改一下保存后');
    await takeShot(phonePage, '08-edit-saved.png');

    // ------------------------------------------------------------------
    // 9) 同款 +1
    // ------------------------------------------------------------------
    currentStep = '08-repeat-plus-one';
    log('步骤：点击“同款 +1”...');
    const repeatBtn = phonePage.getByRole('button', { name: /同款\s*\+1/ }).first();
    await repeatBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    // 真实完成本机请求，再丢弃返回包。手机只能用同一操作编号重发。
    await phonePage.evaluate(() => {
      const saved = window.fetch;
      window.fetch = async (...args) => {
        if (!String(args[0]).includes('/api/repeat')) return saved(...args);
        window.fetch = saved;
        const response = await saved(...args);
        await response.json();
        throw new TypeError('test-only lost receipt');
      };
    });
    await repeatBtn.click();
    const recover = phonePage.getByRole('button', { name: '重试同一笔', exact: true });
    await recover.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await waitForSpoolCount(desktopPage, 4);
    await phonePage.getByText('追加结果待确认', { exact: true }).waitFor();
    assert.equal(await repeatBtn.count(), 0);
    assert.equal(await phonePage.getByRole('button', { name: '撤销', exact: true }).count(), 0);
    await assertNoOverflow(phonePage, '回执丢失提示');
    await takeShot(phonePage, '09-lost-receipt.png');
    const repeatRespPromise = phonePage.waitForResponse(
      (res) => res.url().includes('/api/repeat') && res.request().method() === 'POST',
      { timeout: UI_TIMEOUT_MS },
    );
    await recover.click();
    const repeatResp = await repeatRespPromise;
    assert.equal((await repeatResp.json()).replayed, true, '应取回第一次请求的回执');
    await phonePage
      .getByText('已取回上次回执，没有重复入库')
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    assert.equal(repeatResp.status(), 200, `/api/repeat 返回异常: ${repeatResp.status()}`);

    await waitForSpoolCount(desktopPage, 4);
    await assertNoOverflow(phonePage, '同款+1后');
    await takeShot(phonePage, '09-repeat-plus-one.png');

    // ------------------------------------------------------------------
    // 10) 切查询模式，扫同图不入库
    // ------------------------------------------------------------------
    currentStep = '09-lookup-mode';
    log('步骤：切换“查库存”模式，传同张图验证只查不入库...');
    const lookupTab = phonePage.getByRole('tab', { name: /查库存/ });
    await lookupTab.click();
    await phonePage.waitForFunction(
      () => {
        const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
        return tabs.some(
          (t) => /查库存/.test(t.textContent || '') && t.getAttribute('aria-selected') === 'true',
        );
      },
      { timeout: UI_TIMEOUT_MS },
    );

    const lookupOcr = await uploadImageAndWaitOcr(phonePage, sunluLabelPng, tmpAssetsDir, 'sunlu-lookup');
    assert.equal(
      lookupOcr?.status,
      'lookup',
      `查库存模式上传已入库同图应返回 lookup，实际返回: ${lookupOcr?.status}`,
    );
    await phonePage.getByText('查到库存').first().waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });

    const stateAfterLookup = await getDesktopState(desktopPage);
    assert.equal(stateAfterLookup.spools.length, 4, '查库存模式绝不能增加库存');
    if (editChange.kind === 'weight') {
      const rolls = stateAfterLookup.spools.filter((sp) => sp.specId === sunluSpec.id);
      assert.deepEqual(
        rolls.map((sp) => sp.remainingG).sort((a, b) => a - b),
        [500, 500, 1000],
      );
      assert.equal(
        lookupOcr.totalRemainingG,
        rolls.reduce((g, sp) => g + sp.remainingG, 0),
      );
      await phonePage.getByText('合计剩余 2 kg', { exact: true }).waitFor({ state: 'visible' });
      assert.equal(await phonePage.getByText(/^净重 /).count(), 0);
    }
    await assertNoOverflow(phonePage, '查库存模式');
    await takeShot(phonePage, '10-lookup-no-add.png');

    // ------------------------------------------------------------------
    // 11) 模拟相机权限被拒绝（绝不访问真实摄像头）
    // ------------------------------------------------------------------
    currentStep = '10-camera-denied';
    log('步骤：模拟相机权限被拒绝，检查开启指引与拍照兜底...');
    const startCamBtn = phonePage.getByRole('button', { name: /开启实时扫描/ });
    if ((await startCamBtn.count()) > 0 && (await startCamBtn.isVisible())) {
      await startCamBtn.click();
      await phonePage.getByText('还没打开相机权限').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
      const bodyText = await phonePage.evaluate(() => document.body.innerText);
      assert.match(bodyText, /iPhone|Safari/i, '相机拒绝指引应包含 iPhone Safari 开启路径');
      assert.match(bodyText, /安卓|Chrome/i, '相机拒绝指引应包含安卓 Chrome 开启路径');
      assert.match(bodyText, /改用拍照/, '相机拒绝指引应提供“改用拍照”入口');
      await assertNoOverflow(phonePage, '相机权限拒绝指引');
      await takeShot(phonePage, '11-camera-denied.png');
    } else {
      log('提示：当前视图未显示“开启实时扫描”按钮，跳过相机拒绝点击。');
    }

    // ------------------------------------------------------------------
    // 12) 断线指引（仅测试窗口内切到本机未监听端口，不影响用户网络）
    // ------------------------------------------------------------------
    currentStep = '11-disconnected-guide';
    log('步骤：在隔离测试窗口内模拟 WebSocket 断线，检查断线指引...');
    const unusedPort = await getUnusedLoopbackPort();
    await phonePage.evaluate((port) => {
      window.__qaWsControl?.forceDisconnect(port);
    }, unusedPort);

    await phonePage.getByText('已断开').first().waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await phonePage
      .getByText(/同一局域网.*重连.*Mac.*连不上？/)
      .first()
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const offline = phonePage.getByRole('status').filter({ hasText: /上次结果.*\d{1,2}:\d{2}/ });
    await offline.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    assert.match(await offline.innerText(), /当时\s*3\s*卷/);
    assert.doesNotMatch(await offline.innerText(), /现有/);
    assert.ok(await phonePage.getByRole('tab', { name: '入库', exact: true }).isDisabled());
    await assertNoOverflow(phonePage, '断线指引');
    await takeShot(phonePage, '12-disconnected.png');

    // 恢复测试窗口的 WS 拦截钩子
    await phonePage.evaluate(() => {
      window.__qaWsControl?.restore();
    });

    await phonePage.getByRole('button', { name: '重连', exact: true }).click();
    await phonePage.getByText('已连接').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    assert.equal(await phonePage.getByText('查到库存', { exact: true }).count(), 0, '重连后不沿用上次库存');
    assert.ok(await phonePage.getByRole('tab', { name: '入库', exact: true }).isEnabled());

    // ------------------------------------------------------------------
    // 13) 无效 token 旧链接提示
    // ------------------------------------------------------------------
    currentStep = '12-invalid-token';
    log('步骤：访问无效 token 旧链接，检查重扫提示...');
    const invalidTokenUrl = `${loopbackOrigin}/mobile.html#token=qa-expired-invalid-token`;
    await phonePage.goto(invalidTokenUrl, { waitUntil: 'domcontentloaded' });
    await phonePage
      .getByRole('heading', { name: '连接已失效' })
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const expiredText = await phonePage.evaluate(() => document.body.innerText);
    assert.match(expiredText, /请重新扫电脑上的二维码/, '旧链接提示应明确引导重新扫码');
    assert.equal(
      await phonePage.getByRole('button', { name: '开启实时扫描' }).count(),
      0,
      '旧链接不能继续扫描',
    );
    await assertNoOverflow(phonePage, '无效token旧链接提示');
    await takeShot(phonePage, '13-invalid-token.png');

    log(`全部手机端验收步骤通过！截图输出目录: ${QA_OUT}`);
  } catch (err) {
    console.error(`[qa:phone] 失败于步骤 "${currentStep}": ${redact(err && err.stack ? err.stack : err)}`);
    if (phonePage && !phonePage.isClosed()) {
      try {
        const failShot = path.join(QA_OUT, `failure-${slugify(currentStep)}.png`);
        await phonePage.screenshot({ path: failShot, fullPage: false });
        console.error(`[qa:phone] 已保存失败截图: ${failShot}`);
      } catch (shotErr) {
        console.error(`[qa:phone] 保存失败截图出错: ${redact(shotErr)}`);
      }
      try {
        const visibleText = await phonePage.evaluate(() =>
          document.body ? document.body.innerText.trim() : '',
        );
        console.error(`[qa:phone] 失败时可见页面文字:\n${redact(visibleText).slice(0, 1500)}`);
      } catch (textErr) {
        console.error(`[qa:phone] 读取页面文字出错: ${redact(textErr)}`);
      }
    }
    process.exitCode = 1;
  } finally {
    if (electronApp) {
      try {
        await Promise.race([
          electronApp.close(),
          sleep(5000).then(() => {
            const proc = electronApp.process();
            if (proc && !proc.killed) proc.kill('SIGKILL');
          }),
        ]);
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(tmpUserDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpAssetsDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

run();
