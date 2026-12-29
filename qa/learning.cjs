#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  closeApp,
  createSanitizer,
  installMainProcessMocks,
  queueOpenDialog,
  safeRmDir,
  verifyRuntimeIsolation,
} = require('./helpers.cjs');

let electron;
try {
  ({ _electron: electron } = require('playwright'));
} catch {
  console.error('无法加载 playwright，请通过环境变量 NODE_PATH 指定外部 playwright 所在目录。');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollUntil(fn, timeoutMs, intervalMs = 150, label = '条件超时') {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  if (lastErr) throw lastErr;
  throw new Error(label);
}

async function getDbState(page) {
  return page.evaluate(() => window.bambuApi.getState());
}

async function renderLabelPng(page, outPath, lines) {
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
    ctx.font = 'bold 44px -apple-system, "PingFang SC", "Helvetica Neue", Arial, sans-serif';
    textLines.forEach((line, idx) => ctx.fillText(line, 52, 48 + idx * 78));
    return canvas.toDataURL('image/png');
  }, lines);
  fs.writeFileSync(outPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
  return outPath;
}

async function openPhoneModal(page) {
  const dialog = page.locator('[role="dialog"]', { hasText: '手机扫码' });
  if (await dialog.isVisible().catch(() => false)) return dialog;
  await page.locator('aside button[title="手机扫码"]').click();
  await dialog.waitFor({ state: 'visible', timeout: 8000 });
  return dialog;
}

async function closePhoneModal(page) {
  const dialog = page.locator('[role="dialog"]', { hasText: '手机扫码' });
  if (!(await dialog.isVisible().catch(() => false))) return;
  await dialog.locator('button[aria-label="关闭"]').click();
  await dialog.waitFor({ state: 'hidden', timeout: 5000 });
}

// 核对弹窗：标题为 AddSpecModal 中的「核对识别结果」，按弹窗标题精确定位，避免误匹配其他弹窗
function confirmDialogLocator(page) {
  return page
    .locator('[role="dialog"]')
    .filter({ has: page.locator('header h2', { hasText: /^核对识别结果$/ }) });
}

// 设置页「标签识别记忆」卡片中的记忆条数文案：「已记住 N 条」（精确匹配，避免 1 误配 10）
function memoryCountLocator(page, n) {
  return page.getByText(`已记住 ${n} 条`, { exact: true });
}

async function clickNav(page, label) {
  const btn = page.locator('aside nav[aria-label="主导航"] button', { hasText: label }).first();
  await btn.waitFor({ state: 'visible', timeout: 8000 });
  await btn.click();
  await pollUntil(
    async () => (await btn.getAttribute('aria-current')) === 'page',
    5000,
    80,
    `切换到「${label}」页面超时`,
  );
}

async function captureMaskedFailureShot(page, targetPath) {
  if (!page || page.isClosed()) return;
  const masks = [];
  const qrImg = page.locator('img[alt="连接二维码"]');
  if ((await qrImg.count().catch(() => 0)) > 0) masks.push(qrImg.locator('..'));
  const lanDetails = page.locator('[role="dialog"] details');
  if ((await lanDetails.count().catch(() => 0)) > 0) masks.push(lanDetails);
  const lanSelect = page.locator('select[aria-label="局域网地址"]');
  if ((await lanSelect.count().catch(() => 0)) > 0) masks.push(lanSelect);

  await page
    .evaluate(() => {
      for (const img of document.querySelectorAll('img[alt="连接二维码"]')) {
        img.style.visibility = 'hidden';
      }
      for (const d of document.querySelectorAll('[role="dialog"] details')) {
        d.open = false;
      }
    })
    .catch(() => {});

  await page.screenshot({ path: targetPath, mask: masks, maskColor: '#181a1f' });
}

async function main() {
  const appBin = path.resolve(process.env.APP_BIN || require('electron'));
  const runTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-learning-'));
  const userDataDir = path.join(runTmpDir, 'userdata');
  const fixturesDir = path.join(runTmpDir, 'fixtures');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });

  const outDir =
    process.env.QA_OUT && process.env.QA_OUT.trim() ? path.resolve(process.env.QA_OUT.trim()) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const sanitize = createSanitizer({
    sensitivePaths: [
      [runTmpDir, '<RUN_TMP>'],
      [userDataDir, '<USER_DATA>'],
      [fixturesDir, '<FIXTURES>'],
      outDir ? [outDir, '<QA_OUT>'] : null,
      [appBin, '<APP_BIN>'],
    ].filter(Boolean),
  });
  const log = (msg) => console.log(`[qa:learning] ${sanitize(msg)}`);
  const logErr = (msg) => console.error(`[qa:learning] ${sanitize(msg)}`);

  let electronApp = null;
  let page = null;
  let currentStep = '初始化';
  const pageErrors = [];

  const step = async (title, fn) => {
    currentStep = title;
    log(`▶ ${title}`);
    const res = await fn();
    log(`✓ ${title}`);
    return res;
  };

  try {
    await step('1. 隔离空库启动 BambuMan 并严查路径与初始状态', async () => {
      assert.ok(fs.existsSync(appBin), '未找到可执行的桌面应用二进制文件（请检查 APP_BIN）');

      const launchEnv = { ...process.env };
      delete launchEnv.VITE_DEV_SERVER_URL;
      delete launchEnv.ELECTRON_RUN_AS_NODE;

      electronApp = await electron.launch({
        executablePath: appBin,
        args: [...(process.env.APP_BIN ? [] : [process.cwd()]), `--user-data-dir=${userDataDir}`],
        env: launchEnv,
        timeout: 30000,
      });

      page = await electronApp.firstWindow({ timeout: 25000 });
      page.on('pageerror', (err) => pageErrors.push(sanitize(err)));

      await page.waitForLoadState('domcontentloaded');
      await page.locator('aside nav[aria-label="主导航"]').waitFor({ state: 'visible', timeout: 20000 });
      await installMainProcessMocks(electronApp);

      const runtime = await verifyRuntimeIsolation(electronApp, page, userDataDir);
      assert.equal(runtime.spoolsCount, 0, '隔离空库初始库存应为 0');
      const initState = await getDbState(page);
      assert.equal((initState.labelMemory || []).length, 0, '隔离空库初始标签记忆应为 0');
    });

    const esunImgPath = path.join(fixturesDir, 'esun-pla-plus-sky-blue.png');

    await step('2. 生成 eSUN PLA+ Sky Blue 1kg 标签图并首次电脑 Vision 识别→核对→保存入库', async () => {
      await renderLabelPng(page, esunImgPath, ['eSUN', 'PLA+', 'Sky Blue', '1kg', '205-225C']);

      const phoneDialog = await openPhoneModal(page);
      await queueOpenDialog(electronApp, [esunImgPath]);
      await phoneDialog.getByRole('button', { name: '识别电脑里的照片' }).click();

      const confirmDialog = confirmDialogLocator(page);
      await confirmDialog.waitFor({ state: 'visible', timeout: 30000 });

      // 确认前不应提前入库
      assert.equal((await getDbState(page)).spools.length, 0, '首次核对保存前库存应仍为 0');

      await confirmDialog.getByRole('button', { name: '确认并入库', exact: true }).click();
      await confirmDialog.waitFor({ state: 'hidden', timeout: 10000 });

      const afterFirst = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.spools.length === 1 && (st.labelMemory || []).length === 1 ? st : null;
        },
        10000,
        150,
        '首次保存并入库后 getState 未更新为 1 卷库存与 1 条记忆',
      );
      const spec = afterFirst.specs.find((s) => s.id === afterFirst.spools[0].specId);
      assert.ok(spec, '应能查到首次入库对应的耗材规格');
      assert.equal(spec.brandId, 'esun', `期望品牌为 esun，实际为 ${spec.brandId}`);
      assert.equal(afterFirst.labelMemory[0].uses, 1, '首次确认后记忆 uses 应为 1');
    });

    await step('3. 同图片再次识别→命中记忆自动入库（不弹核对窗）', async () => {
      const phoneDialog = await openPhoneModal(page);
      await queueOpenDialog(electronApp, [esunImgPath]);
      await phoneDialog.getByRole('button', { name: '识别电脑里的照片' }).click();

      const afterSecond = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.spools.length === 2 ? st : null;
        },
        30000,
        200,
        '同图片再识别未能自动入库',
      );
      assert.equal((afterSecond.labelMemory || []).length, 1, '同图再识别后记忆数应仍为 1');
      assert.equal(afterSecond.labelMemory[0].uses, 2, '自动入库后记忆 uses 应递增为 2');

      const confirmDialog = confirmDialogLocator(page);
      assert.equal(await confirmDialog.isVisible().catch(() => false), false, '自动入库不应弹出核对弹窗');

      await closePhoneModal(page);
    });

    await step('4. 设置页显示 1 条记忆→关闭「确认过的标签直接入库」', async () => {
      await clickNav(page, '设置');
      await memoryCountLocator(page, 1).waitFor({ state: 'visible', timeout: 8000 });

      const autoAddSwitch = page.getByRole('switch', { name: '确认过的标签直接入库' });
      await autoAddSwitch.waitFor({ state: 'visible', timeout: 8000 });
      assert.equal(
        await autoAddSwitch.getAttribute('aria-checked'),
        'true',
        '默认应开启「确认过的标签直接入库」',
      );
      await autoAddSwitch.click();
      const afterToggle = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.settings.autoAddKnownLabels === false ? st : null;
        },
        5000,
        100,
        '关闭「确认过的标签直接入库」未生效',
      );
      assert.equal(afterToggle.settings.autoAddKnownLabels, false);
      await pollUntil(
        async () => (await autoAddSwitch.getAttribute('aria-checked')) === 'false',
        5000,
        80,
        '关闭后开关 aria-checked 未变为 false',
      );
      // 关闭开关不影响记忆条数
      await memoryCountLocator(page, 1).waitFor({ state: 'visible', timeout: 5000 });
    });

    await step('5. 再次识别同图→弹出确认窗→点取消（库存不增加）', async () => {
      const phoneDialog = await openPhoneModal(page);
      await queueOpenDialog(electronApp, [esunImgPath]);
      await phoneDialog.getByRole('button', { name: '识别电脑里的照片' }).click();

      const confirmDialog = confirmDialogLocator(page);
      await confirmDialog.waitFor({ state: 'visible', timeout: 30000 });

      await confirmDialog.getByRole('button', { name: '取消', exact: true }).click();
      await confirmDialog.waitFor({ state: 'hidden', timeout: 8000 });

      const afterCancel = await getDbState(page);
      assert.equal(afterCancel.spools.length, 2, '取消确认后库存不应增加');
      assert.equal((afterCancel.labelMemory || []).length, 1, '取消确认后记忆条数应保持 1');

      await closePhoneModal(page);
    });

    await step('6. 设置页清空记忆（库存不变）并做最终状态与隔离校验', async () => {
      await clickNav(page, '设置');
      await memoryCountLocator(page, 1).waitFor({ state: 'visible', timeout: 8000 });
      await page.getByRole('button', { name: '清空识别记忆' }).click();
      await page.getByText('清空 1 条记忆', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
      await page.getByRole('button', { name: '确认清空' }).click();

      // 清空后：条数归零，清空按钮与二次确认条都应消失
      await memoryCountLocator(page, 1).waitFor({ state: 'detached', timeout: 8000 });
      await page.getByRole('button', { name: '清空识别记忆' }).waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(
        await page.getByRole('button', { name: '确认清空' }).count(),
        0,
        '清空后不应残留「确认清空」按钮',
      );
      assert.equal(
        await page.getByRole('switch', { name: '确认过的标签直接入库' }).getAttribute('aria-checked'),
        'false',
        '清空记忆后开关应保持关闭',
      );

      const finalState = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return (st.labelMemory || []).length === 0 ? st : null;
        },
        5000,
        100,
        '清空记忆后 getState.labelMemory 应为空',
      );
      assert.equal(finalState.spools.length, 2, '清空记忆不应影响已有库存');
      assert.equal(finalState.settings.autoAddKnownLabels, false, '自动入库开关状态应保持关闭');

      const finalRuntime = await verifyRuntimeIsolation(electronApp, page, userDataDir);
      assert.equal(finalRuntime.hasPrinter, false);
      assert.equal(pageErrors.length, 0, `渲染进程出现未捕获异常 (${pageErrors.length} 条)`);
    });

    log('=== 标签识别记忆验收全部通过 ===');
  } catch (err) {
    logErr(`✗ 验收失败（步骤：${currentStep}）：${sanitize(err)}`);
    if (outDir && page && !page.isClosed()) {
      const failShot = path.join(outDir, 'learning-failure.png');
      await captureMaskedFailureShot(page, failShot).catch(() => {});
      logErr(`  已保存脱敏失败截图: learning-failure.png`);
    }
    process.exitCode = 1;
  } finally {
    await closeApp(electronApp);
    safeRmDir(runTmpDir);
  }
}

main();
