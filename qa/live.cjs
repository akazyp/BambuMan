'use strict';

/**
 * BambuMan 手机端实时扫描与手输色号端到端验收脚本
 *
 * 运行方式（npm ci 并完成构建后）：
 *   QA_OUT=/path/to/screenshots node qa/live.cjs
 *   APP_BIN=/path/to/BambuMan node qa/live.cjs
 *
 * 安全约束：
 * - 强制使用独立临时 --user-data-dir，启动后严查 userData 路径，绝不触碰真实用户数据
 * - 隔离 BrowserWindow 无 preload、仅对本机回环地址放行测试证书、彻底禁止真实相机/音频权限
 * - 通过内存 canvas.captureStream 模拟视频流，不触碰真实相机、麦克风、打印机或系统设置
 * - 不打印 token、局域网 IP、完整连接网址或二维码，走真实 /api/ocr 与 Apple Vision
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const APP_BIN = path.resolve(process.env.APP_BIN || require('electron'));
const QA_OUT = path.resolve(process.env.QA_OUT || path.join(os.tmpdir(), 'bambuman-qa-live-out'));

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const OCR_TIMEOUT_MS = 35000;
const UI_TIMEOUT_MS = 15000;
const ANIM_SETTLE_MS = 350;

let currentStep = 'bootstrap';
let sensitiveToken = '';

function redact(text) {
  let out = String(text ?? '');
  if (sensitiveToken) {
    out = out.split(sensitiveToken).join('[REDACTED_TOKEN]');
    out = out.split(encodeURIComponent(sensitiveToken)).join('[REDACTED_TOKEN]');
  }
  out = out.replace(/([?#&]token=)[^&\s'"`)]+/gi, '$1[REDACTED_TOKEN]');
  out = out.replace(/\b(?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g, '[REDACTED_IP]');
  out = out.replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, '[REDACTED_IMAGE]');
  return out;
}

function log(msg) {
  console.log(`[qa:live] ${redact(msg)}`);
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

async function takeShot(page, fileName) {
  await sleep(ANIM_SETTLE_MS);
  const dest = path.join(QA_OUT, fileName);
  await page.screenshot({ path: dest, fullPage: false });
  log(`截图已保存: ${fileName}`);
  return dest;
}

function createOcrEventTracker(page) {
  const events = [];
  let cursor = 0;
  let waiter = null;

  page.on('response', async (res) => {
    if (!res.url().includes('/api/ocr') || res.request().method() !== 'POST') return;
    let body;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const ev = {
      httpStatus: res.status(),
      status: body?.status ?? 'unknown',
      specId: body?.spec?.id ?? null,
      scanId: body?.scanId ?? null,
      body,
    };
    events.push(ev);
    log(`OCR 实时响应: http=${ev.httpStatus} status=${ev.status}`);
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve();
    }
  });

  return {
    resetCursor() {
      cursor = events.length;
    },
    async waitFor(predicate, desc, timeoutMs = OCR_TIMEOUT_MS) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        while (cursor < events.length) {
          const ev = events[cursor++];
          assert.equal(ev.httpStatus, 200, `/api/ocr 返回异常状态码: ${ev.httpStatus}`);
          if (predicate(ev)) return ev;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await Promise.race([
          new Promise((resolve) => {
            waiter = resolve;
          }),
          sleep(Math.min(remaining, 1000)),
        ]);
      }
      throw new Error(`等待 /api/ocr 响应超时: ${desc}`);
    },
  };
}

async function setCanvasScene(phonePage, scene) {
  await phonePage.evaluate((nextScene) => {
    if (!window.__qaLiveCanvas) throw new Error('window.__qaLiveCanvas 未初始化');
    window.__qaLiveCanvas.setScene(nextScene);
  }, scene);
}

async function confirmDraftIfNeeded(phonePage, ocrEvent) {
  if (ocrEvent.status === 'added') return;
  assert.equal(
    ocrEvent.status,
    'third_party_draft',
    `期望识别为 added 或 third_party_draft，实际为: ${ocrEvent.status}`,
  );
  const confirmBtn = phonePage.getByRole('button', { name: /入库，扫下一个/ });
  await confirmBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
  const confirmRespPromise = phonePage.waitForResponse(
    (res) => res.url().includes('/api/confirm') && res.request().method() === 'POST',
    { timeout: UI_TIMEOUT_MS },
  );
  await confirmBtn.click();
  const confirmResp = await confirmRespPromise;
  assert.equal(confirmResp.status(), 200, `/api/confirm 返回异常: ${confirmResp.status()}`);
  const dialog = phonePage.locator('[role="dialog"]').last();
  await dialog.waitFor({ state: 'hidden', timeout: UI_TIMEOUT_MS });
}

async function run() {
  assert.ok(fs.existsSync(APP_BIN), `未找到可执行文件: ${APP_BIN}（可通过 APP_BIN 环境变量指定）`);

  fs.mkdirSync(QA_OUT, { recursive: true });
  const tmpUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-live-ud-'));
  const realHomeUserData = realpathSafe(
    path.join(os.homedir(), 'Library', 'Application Support', 'bambuman'),
  );
  const expectedUserData = realpathSafe(tmpUserDataDir);

  let electronApp = null;
  let phonePage = null;

  try {
    // ------------------------------------------------------------------
    // 0) 启动打包应用（隔离 userData）并严格校验隔离
    // ------------------------------------------------------------------
    currentStep = 'launch-electron';
    log('启动测试 Electron 实例（独立临时 userData）...');
    electronApp = await _electron.launch({
      executablePath: APP_BIN,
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
    // 1) 启动伴侣服务并打开 390x844 隔离手机窗口（仅连本机回环）
    // ------------------------------------------------------------------
    currentStep = 'open-phone-window';
    const companion = await desktopPage.evaluate(() => window.bambuApi.startCompanion());
    assert.equal(companion.running, true, '伴侣服务未能启动');
    assert.ok(companion.url && companion.token, '伴侣服务未返回有效地址或凭证');
    sensitiveToken = companion.token;

    const parsedCompanionUrl = new URL(companion.url);
    const companionPort = Number(parsedCompanionUrl.port || companion.port);
    const loopbackOrigin = `${parsedCompanionUrl.protocol}//127.0.0.1:${companionPort}`;
    assert.equal(parsedCompanionUrl.origin, loopbackOrigin);
    assert.ok(parsedCompanionUrl.hash, '配对会话应仅在链接片段中');
    const phoneUrl = parsedCompanionUrl.href;
    log(`伴侣服务已启动（本机回环端口 ${companionPort}，token/IP 已隐藏）`);

    const phonePagePromise = electronApp.waitForEvent('window', (p) => p !== desktopPage);
    await electronApp.evaluate(
      async ({ BrowserWindow, session }, opts) => {
        const ses = session.fromPartition(opts.partition, { cache: false });

        ses.setCertificateVerifyProc((request, callback) => {
          const host = String(request.hostname || '').toLowerCase();
          if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
            callback(0);
          } else {
            callback(-2);
          }
        });

        // 彻底禁止真实摄像头/麦克风等系统权限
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
        partition: `qa-live-isolated-${Date.now()}`,
        width: PHONE_WIDTH,
        height: PHONE_HEIGHT,
      },
    );

    phonePage = await phonePagePromise;
    await phonePage.waitForLoadState('domcontentloaded');

    // 注入内存画布 canvas.captureStream 模拟手机视频输入（绝不触碰真实相机）
    await phonePage.addInitScript(() => {
      let canvas = null;
      let ctx = null;
      let scene = 'bambu';
      let tick = 0;
      let timerId = null;
      const captures = new Map();

      function ensureCanvas() {
        if (canvas && ctx) return;
        canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        ctx = canvas.getContext('2d');
      }

      function draw() {
        ensureCanvas();
        if (!ctx || !canvas) return;
        const w = canvas.width;
        const h = canvas.height;

        if (scene === 'blank') {
          ctx.fillStyle = '#14161a';
          ctx.fillRect(0, 0, w, h);
        } else if (captures.has(scene)) {
          const label = captures.get(scene);
          ctx.fillStyle = '#26272b';
          ctx.fillRect(0, 0, w, h);
          const width = 744;
          const height = (width * label.naturalHeight) / label.naturalWidth;
          ctx.drawImage(label, (w - width) / 2, (h - height) / 2, width, height);
          // 另一卷的有效编码放在取景框上方，误用原视频中心裁切时将被一并读入。
          ctx.fillStyle = '#fff';
          ctx.font = 'bold 52px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('Filament Code 10501', w / 2, 398);
        } else {
          // 深色背景 + 中央留足边距的白色大字拓竹标签，确保落在实时裁剪框内
          ctx.fillStyle = '#1c1f26';
          ctx.fillRect(0, 0, w, h);

          const cardX = 220;
          const cardY = 160;
          const cardW = w - 440;
          const cardH = h - 320;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(cardX, cardY, cardW, cardH);

          ctx.fillStyle = '#111111';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          ctx.font = 'bold 56px -apple-system, "Helvetica Neue", Arial, sans-serif';
          ctx.fillText('Bambu Lab', w / 2, cardY + 86);

          ctx.font = 'bold 52px -apple-system, "Helvetica Neue", Arial, sans-serif';
          ctx.fillText('PLA Basic', w / 2, cardY + 166);

          ctx.font = 'bold 74px -apple-system, "Helvetica Neue", Arial, sans-serif';
          ctx.fillText('10501', w / 2, cardY + 258);

          ctx.font = 'bold 38px -apple-system, "Helvetica Neue", Arial, sans-serif';
          ctx.fillText('Bambu Green  1kg', w / 2, cardY + 340);
        }

        // 角落 1px 微变确保 captureStream 持续输出新帧
        tick = (tick + 1) % 2;
        ctx.fillStyle = tick === 0 ? '#14161a' : '#15171b';
        ctx.fillRect(0, 0, 2, 2);
      }

      window.__qaLiveCanvas = {
        async setPhoto(name, data) {
          const image = new Image();
          image.src = data;
          await image.decode();
          captures.set(name, image);
          canvas.width = 1080;
          canvas.height = 1920;
          scene = name;
          draw();
        },
        setScene(nextScene) {
          scene = nextScene;
          draw();
        },
      };

      const fakeGetUserMedia = async () => {
        draw();
        if (!timerId) {
          timerId = window.setInterval(draw, 250);
        }
        return canvas.captureStream(15);
      };

      const mediaDevicesProxy = {
        getUserMedia: fakeGetUserMedia,
        enumerateDevices: () => Promise.resolve([]),
      };
      try {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          get: () => mediaDevicesProxy,
        });
      } catch {
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = fakeGetUserMedia;
        }
      }
    });

    const ocrTracker = createOcrEventTracker(phonePage);

    await phonePage.goto(phoneUrl, { waitUntil: 'domcontentloaded' });
    await phonePage.getByText('已连接').waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await sleep(ANIM_SETTLE_MS);

    // ------------------------------------------------------------------
    // 2) 开启实时扫描 -> 首次识别自动入库（或确认入库），库存 1 卷
    // ------------------------------------------------------------------
    currentStep = '01-live-first-add';
    log('步骤：点击“开启实时扫描”，等待拓竹 10501 首次识别入库...');
    await setCanvasScene(phonePage, 'bambu');
    ocrTracker.resetCursor();

    const startCamBtn = phonePage.getByRole('button', { name: /开启实时扫描/ });
    await startCamBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await startCamBtn.click();
    const frame = phonePage.getByRole('group', { name: '标签取景框' });
    await frame.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const initialBounds = await frame.boundingBox();
    assert.ok(initialBounds && initialBounds.width > 0 && initialBounds.height > 0, '取景框应可见');

    const firstMatch = await ocrTracker.waitFor(
      (ev) => ev.status === 'added' || ev.status === 'third_party_draft',
      '首次识别拓竹 10501',
    );
    await confirmDraftIfNeeded(phonePage, firstMatch);

    const stateAfterFirst = await waitForSpoolCount(desktopPage, 1);
    assert.equal(stateAfterFirst.spools[0].specId, 'bambu-10501', '首卷应为 bambu-10501');
    await takeShot(phonePage, '01-live-first-added.png');
    assert.deepEqual(await frame.boundingBox(), initialBounds, '识别结果不能移动取景框');

    // ------------------------------------------------------------------
    // 3) 同画面至少两次 cooldown_same，仍仅 1 卷
    // ------------------------------------------------------------------
    currentStep = '02-live-cooldown-same';
    log('步骤：保持同画面，验证至少两次 cooldown_same 且库存仍为 1 卷...');
    await ocrTracker.waitFor((ev) => {
      assert.notEqual(ev.status, 'added', '同画面冷却期内不应重复入库');
      return ev.status === 'cooldown_same';
    }, '第 1 次 cooldown_same');

    await ocrTracker.waitFor((ev) => {
      assert.notEqual(ev.status, 'added', '同画面冷却期内不应重复入库');
      return ev.status === 'cooldown_same';
    }, '第 2 次 cooldown_same');

    const stateAfterCooldown = await getDesktopState(desktopPage);
    assert.equal(stateAfterCooldown.spools.length, 1, '连续 cooldown_same 后库存应仍为 1 卷');
    await takeShot(phonePage, '02-live-cooldown-same.png');
    await phonePage.getByRole('button', { name: '暂停', exact: true }).click();
    const win = await electronApp.browserWindow(phonePage);
    for (const [width, height] of [
      [320, 568],
      [375, 667],
      [844, 390],
      [PHONE_WIDTH, PHONE_HEIGHT],
    ]) {
      await win.evaluate(
        (w, dims) => {
          w.setResizable(true);
          w.setContentSize(dims[0], dims[1]);
        },
        [width, height],
      );
      await phonePage.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height], {
        timeout: 4000,
      });
      const bounds = await frame.boundingBox();
      const tools = await phonePage.locator('footer').boundingBox();
      assert.ok(bounds && tools && bounds.width > 100 && bounds.height > 100, '取景范围过小');
      assert.ok(
        bounds.y + bounds.height <= tools.y || bounds.x + bounds.width <= tools.x,
        '结果条遮挡了取景框',
      );
      assert.ok(
        await phonePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        '页面不应横向溢出',
      );
      assert.ok(
        await phonePage.evaluate(() => {
          const controls = [
            ...document.querySelectorAll('header [role=tab], header button, header button + span'),
          ];
          return controls.every((el) => {
            const rect = el.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el);
            return rect.left >= 0 && rect.right <= innerWidth && range.getBoundingClientRect().height < 28;
          });
        }),
        '顶栏操作或连接状态发生换行或越界',
      );
      await takeShot(phonePage, `paused-${width}x${height}.png`);
    }
    assert.deepEqual(await frame.boundingBox(), initialBounds);
    ocrTracker.resetCursor();
    await phonePage.getByRole('button', { name: '继续', exact: true }).click();
    await ocrTracker.waitFor((e) => {
      assert.notEqual(e.status, 'added', '暂停恢复不能重复入库');
      return e.status === 'cooldown_same';
    }, '暂停后恢复仍保留防重状态');

    // ------------------------------------------------------------------
    // 4) 空白一帧后同款仍跳过（仍仅 1 卷）
    // ------------------------------------------------------------------
    currentStep = '03-live-one-blank-still-skip';
    log('步骤：切换空白一帧后再切回同款，验证仍跳过且库存仍为 1 卷...');
    await setCanvasScene(phonePage, 'blank');
    await ocrTracker.waitFor(
      (ev) => ev.status === 'no_text' || ev.status === 'no_match',
      '单帧空白 no_text/no_match',
    );

    // 仅一帧空白后立刻切回同款画面
    await setCanvasScene(phonePage, 'bambu');
    await ocrTracker.waitFor((ev) => {
      assert.notEqual(ev.status, 'added', '仅空白一帧后切回同款不应入库');
      return ev.status === 'cooldown_same';
    }, '空白一帧后同款仍应返回 cooldown_same');

    const stateAfterOneBlank = await getDesktopState(desktopPage);
    assert.equal(stateAfterOneBlank.spools.length, 1, '空白一帧后同款跳过，库存应仍为 1 卷');
    await takeShot(phonePage, '03-live-one-blank-skip.png');

    // ------------------------------------------------------------------
    // 5) 连续两帧空白后再出现同款能入库，最终 2 卷
    // ------------------------------------------------------------------
    currentStep = '04-live-two-blanks-then-add';
    log('步骤：连续两帧空白后切回同款，验证解除防重并入库第 2 卷...');
    await setCanvasScene(phonePage, 'blank');
    await ocrTracker.waitFor((ev) => ev.status === 'no_text' || ev.status === 'no_match', '连续空白第 1 帧');
    await ocrTracker.waitFor((ev) => ev.status === 'no_text' || ev.status === 'no_match', '连续空白第 2 帧');

    await setCanvasScene(phonePage, 'bambu');
    const secondMatch = await ocrTracker.waitFor(
      (ev) => ev.status === 'added' || ev.status === 'third_party_draft',
      '连续两帧空白后同款再次入库',
    );
    await confirmDraftIfNeeded(phonePage, secondMatch);

    const stateAfterSecond = await waitForSpoolCount(desktopPage, 2);
    assert.equal(stateAfterSecond.spools.length, 2, '连续两帧空白后再扫同款，最终应为 2 卷');
    await takeShot(phonePage, '04-live-second-added.png');

    // ------------------------------------------------------------------
    // 6) 手输 5 位色号入库一次，并验证能撤销
    // ------------------------------------------------------------------
    currentStep = '05-manual-code-add-and-undo';
    log('步骤：手输 5 位色号 10501 入库一次，再撤销...');
    const manualBtn = phonePage.getByRole('button', { name: /手动录入/ });
    await manualBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await manualBtn.click();

    const manualDialog = phonePage.getByRole('dialog', { name: /手动录入/ });
    await manualDialog.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });

    const codeInput = manualDialog.locator('input');
    await codeInput.fill('10501');
    await manualDialog.getByRole('button', { name: /^核对.*10501/ }).click();
    const submitBtn = phonePage.getByRole('button', { name: '确认入库' });
    await submitBtn.click();
    await manualDialog.waitFor({ state: 'hidden', timeout: UI_TIMEOUT_MS });

    await waitForSpoolCount(desktopPage, 3);
    await takeShot(phonePage, '05-manual-code-added.png');

    const undoBtn = phonePage.getByRole('button', { name: /撤销/ }).first();
    await undoBtn.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    const undoRespPromise = phonePage.waitForResponse(
      (res) => res.url().includes('/api/undo') && res.request().method() === 'POST',
      { timeout: UI_TIMEOUT_MS },
    );
    await undoBtn.click();
    const undoResp = await undoRespPromise;
    assert.equal(undoResp.status(), 200, `/api/undo 返回异常: ${undoResp.status()}`);

    await phonePage
      .getByText(/已撤销/)
      .first()
      .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
    await waitForSpoolCount(desktopPage, 2);
    await takeShot(phonePage, '06-manual-code-undone.png');

    if (process.env.TEST_DIR) {
      currentStep = '07-live-parameters';
      const showPhoto = async (name) => {
        const img = fs.readFileSync(path.join(process.env.TEST_DIR, name + '.png'));
        await phonePage.evaluate(({ name, data }) => window.__qaLiveCanvas.setPhoto(name, data), {
          name,
          data: 'data:image/png;base64,' + img.toString('base64'),
        });
      };
      await showPhoto('b-table');
      const result = await ocrTracker.waitFor((e) => e.status === 'added', '实拍参数表实时入库');
      assert.equal(result.specId, 'bambu-10502', '应只识别框内的 10502');
      assert.ok(!result.body.rawText.includes('10501'), '不应识别框外相邻标签');
      await waitForSpoolCount(desktopPage, 3);
      await takeShot(phonePage, '07-live-parameters.png');
      assert.deepEqual(await frame.boundingBox(), initialBounds);
      await phonePage.getByRole('button', { name: '收起结果' }).click();
      assert.deepEqual(await frame.boundingBox(), initialBounds, '收起结果不能移动取景框');
      await showPhoto('b-weak');
      for (let index = 0; index < 2; index++) {
        await ocrTracker.waitFor((e) => {
          assert.notEqual(e.status, 'added');
          return e.status === 'no_match' && e.body.message === '请拍清耗材编码';
        }, '缺少编码时等待补拍');
      }
      await setCanvasScene(phonePage, 'b-table');
      await ocrTracker.waitFor((e) => {
        assert.notEqual(e.status, 'added', '遮挡编码后不应重复入库');
        return e.status === 'cooldown_same' && e.specId === 'bambu-10502';
      }, '局部遮挡后仍正确防重');
      assert.equal((await getDesktopState(desktopPage)).spools.length, 3);
      log('实拍参数区、框外相邻编码、收起结果、短暂遮挡防重均通过');

      currentStep = '08-live-brandless-third-party';
      await showPhoto('q-body');
      const partial = await ocrTracker.waitFor(
        (e) => {
          assert.notEqual(e.status, 'added', '没有已确认记录的局部图不能自动入库');
          return e.status === 'third_party_draft';
        },
        '首行未拍到的七竹参数区',
        10000,
      );
      assert.equal(partial.body.draft.detectedBrandName, '七竹');
      assert.equal(partial.body.draft.colorName, '哑光大理石');
      assert.ok(partial.body.draft.missing.includes('series'));
      const sheet = phonePage.getByRole('dialog', { name: '确认耗材信息' });
      await sheet.waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS });
      assert.equal(await sheet.locator('#confirm-series-input').inputValue(), '');
      assert.equal(await sheet.locator('#confirm-brand-input').inputValue(), '七竹');
      assert.equal((await getDesktopState(desktopPage)).spools.length, 3);
      await takeShot(phonePage, '08-live-brandless-third-party.png');
    }

    log(`全部实时扫描与手输色号验收通过！截图目录: ${QA_OUT}`);
  } catch (err) {
    console.error(`[qa:live] 失败于步骤 "${currentStep}": ${redact(err && err.stack ? err.stack : err)}`);
    if (phonePage && !phonePage.isClosed()) {
      try {
        const failShot = path.join(QA_OUT, `failure-${slugify(currentStep)}.png`);
        await phonePage.screenshot({ path: failShot, fullPage: false });
        console.error(`[qa:live] 已保存失败截图: ${failShot}`);
      } catch (shotErr) {
        console.error(`[qa:live] 保存失败截图出错: ${redact(shotErr)}`);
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
  }
}

run();
