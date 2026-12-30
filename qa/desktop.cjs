#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const modelTimeout = process.env.APP_BIN ? 45000 : 10000;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  assertFriendlyChineseError,
  buildColoredThreeMf,
  clearShellOpenPathCalls,
  closeApp,
  compareCopyState,
  createSanitizer,
  getMockStats,
  installMainProcessMocks,
  prepareCopyUserData,
  queueOpenDialog,
  queueSaveDialog,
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

async function pollUntil(fn, timeoutMs, intervalMs = 100, label = '条件超时') {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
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

async function waitToastsCleared(page, timeoutMs = 8500) {
  const toasts = page.locator('.toasts > div');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await toasts.count()) === 0) return;
    await sleep(150);
  }
}

async function readVisibleToastText(page, timeoutMs = 8000) {
  const toast = page.locator('.toasts > div').last();
  await toast.waitFor({ state: 'visible', timeout: timeoutMs });
  return toast.evaluate((el) => {
    const clone = el.cloneNode(true);
    for (const btn of clone.querySelectorAll('button')) btn.remove();
    return (clone.textContent || '').trim();
  });
}

async function clickNav(page, label) {
  const navBtn = page.locator('aside nav[aria-label="主导航"] button', { hasText: label }).first();
  await navBtn.waitFor({ state: 'visible', timeout: 10000 });
  await navBtn.click();
  await pollUntil(
    async () => (await navBtn.getAttribute('aria-current')) === 'page',
    5000,
    80,
    `切换到「${label}」页面超时`,
  );
}

async function openCommandPaletteViaShortcut(page) {
  const dialog = page.locator('[role="dialog"][aria-label="快速入库"]');
  if (await dialog.isVisible()) return dialog;
  // 先确保焦点在文档主体而非 select 等控件中
  await page
    .locator('main h1')
    .first()
    .click({ force: true })
    .catch(() => {});
  await page.keyboard.press('Meta+k');
  await dialog.waitFor({ state: 'visible', timeout: 5000 });
  return dialog;
}

async function clickOpenThreeMfButton(page) {
  const emptyBtn = page.getByRole('button', { name: '打开 .3mf 模型' });
  if (await emptyBtn.isVisible().catch(() => false)) {
    await emptyBtn.click();
    return;
  }
  const topBtn = page.getByRole('button', { name: '打开模型' });
  await topBtn.waitFor({ state: 'visible', timeout: 5000 });
  await topBtn.click();
}

async function triggerAndVerifyError(page, action, context, forbiddenPathFragments) {
  await waitToastsCleared(page);
  await action();
  const text = await readVisibleToastText(page, context.includes('3MF') ? modelTimeout : 8000);
  assertFriendlyChineseError(text, context, forbiddenPathFragments);
  return text;
}

async function main() {
  const appBin = path.resolve(process.env.APP_BIN || require('electron'));
  const copySource = process.env.QA_COPY ? path.resolve(process.env.QA_COPY) : null;
  const isCopyMode = Boolean(copySource);
  const allowScreenshots = !isCopyMode;

  const runTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-run-'));
  const userDataDir = path.join(runTmpDir, 'userdata');
  const fixturesDir = path.join(runTmpDir, 'fixtures');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });
  if (process.env.QA_FLEET && !process.env.QA_COPY)
    require('./helpers.cjs').seedOfflinePrinters(userDataDir, true);

  let outDir = null;
  let outDirTag = '';
  if (allowScreenshots) {
    if (process.env.QA_OUT && process.env.QA_OUT.trim()) {
      outDir = path.resolve(process.env.QA_OUT.trim());
      fs.mkdirSync(outDir, { recursive: true });
      outDirTag = '$QA_OUT';
    } else {
      outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-out-'));
      outDirTag = `<TMP>/${path.basename(outDir)}`;
    }
  }

  const sanitize = createSanitizer({
    sensitivePaths: [
      [runTmpDir, '<RUN_TMP>'],
      [userDataDir, '<USER_DATA>'],
      [fixturesDir, '<FIXTURES>'],
      outDir ? [outDir, '<QA_OUT>'] : null,
      copySource ? [copySource, '<QA_COPY>'] : null,
      [appBin, '<APP_BIN>'],
    ].filter(Boolean),
  });

  const log = (msg) => console.log(sanitize(msg));
  const logErr = (msg) => console.error(sanitize(msg));

  let electronApp = null;
  let page = null;
  let currentStep = '初始化';
  let shotSeq = 0;
  const shotFiles = [];
  const pageErrors = [];
  const unexpectedAlerts = [];

  const step = async (title, fn) => {
    currentStep = title;
    log(`▶ ${title}`);
    const result = await fn();
    log(`✓ ${title}`);
    return result;
  };

  const snap = async (slug, opts = {}) => {
    if (!allowScreenshots || !page || page.isClosed()) return null;
    shotSeq += 1;
    const filename = `${String(shotSeq).padStart(2, '0')}-${slug}.png`;
    const target = path.join(outDir, filename);
    await page.screenshot({ path: target, ...opts });
    shotFiles.push(filename);
    log(`  [截图] ${filename}`);
    return filename;
  };

  const launchDesktopApp = async () => {
    assert.ok(fs.existsSync(appBin), '未找到可执行的桌面应用二进制文件（请检查 APP_BIN 或先打包）');

    const launchEnv = { ...process.env };
    delete launchEnv.VITE_DEV_SERVER_URL;
    delete launchEnv.ELECTRON_RUN_AS_NODE;

    electronApp = await electron.launch({
      executablePath: appBin,
      args: [...(process.env.APP_BIN ? [] : [process.cwd()]), `--user-data-dir=${userDataDir}`],
      env: launchEnv,
      // 首次从只读镜像经 Rosetta 翻译要额外时间。各页面和操作保留正常超时。
      timeout: process.env.APP_BIN ? 120000 : 30000,
    });

    page = await electronApp.firstWindow({ timeout: 25000 });
    page.on('pageerror', (err) => {
      pageErrors.push(sanitize(err));
    });
    page.on('dialog', async (dlg) => {
      unexpectedAlerts.push(sanitize(dlg.message()));
      await dlg.dismiss().catch(() => {});
    });

    await page.waitForLoadState('domcontentloaded');
    await page.locator('aside nav[aria-label="主导航"]').waitFor({ state: 'visible', timeout: 20000 });
    await installMainProcessMocks(electronApp);
    return verifyRuntimeIsolation(
      electronApp,
      page,
      userDataDir,
      !!process.env.QA_FLEET && !process.env.QA_COPY,
    );
  };

  try {
    if (isCopyMode) {
      // =========================================================================
      // 模式二：QA_COPY 去敏副本迁移与一致性校验（严禁打印具体内容或任何截图）
      // =========================================================================
      log('=== BambuMan 桌面端验收（QA_COPY 副本校验模式，禁止截图与内容打印）===');

      const baseline = await step('1. 复制去敏数据到全新临时目录并移除打印机与后台同步', async () => {
        const prepared = prepareCopyUserData(copySource, userDataDir);
        log(
          `  源格式: ${prepared.sourceFormat}，待校验 spools=${prepared.spools.length} 卷，` +
            `自定义颜色=${prepared.customSpecs.length}，自定义品牌=${prepared.customBrands.length}`,
        );
        return prepared;
      });

      await step('2. 启动隔离实例并校验 userData 路径与空打印机', async () => {
        const runtime = await launchDesktopApp();
        assert.ok(!runtime.info.notice, '副本加载触发了意外的数据恢复提示');
      });

      const summary = await step('3. 校验应用内 spools、用户颜色、品牌、条码与设置一致', async () => {
        const appState = await getDbState(page);
        const res = compareCopyState(baseline, appState, userDataDir);
        log(
          `  校验一致：spools=${res.spoolsCount} 卷，自定义颜色=${res.customSpecsCount}，` +
            `自定义品牌=${res.customBrandsCount}，内置条码规格=${res.barcodeSpecsCount}，标签记忆=${res.labelMemoryCount}`,
        );
        return res;
      });

      await step('4. 巡检主界面各页渲染无异常（不截图、不打印内容）', async () => {
        if (summary.spoolsCount > 0) {
          const emptyHeading = page.getByRole('heading', { name: '把第一卷耗材放上来' });
          assert.equal(await emptyHeading.isVisible().catch(() => false), false, '有库存时不应显示空状态页');
        }
        await clickNav(page, '收纳');
        assert.equal((await page.locator('main h1').first().textContent())?.trim(), '收纳');

        await clickNav(page, '品牌');
        assert.equal((await page.locator('main h1').first().textContent())?.trim(), '品牌');

        await clickNav(page, '打印机');
        assert.equal((await page.locator('main h1').first().textContent())?.trim(), '打印机');
        await page.getByText('未连接', { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 });
        await page.locator('main header').getByText('未连接').waitFor({ state: 'visible', timeout: 5000 });

        await clickNav(page, '设置');
        assert.equal((await page.locator('main h1').first().textContent())?.trim(), '设置');

        // 再次确认全程未触碰打印机、后台同步与外部打开
        const finalRuntime = await verifyRuntimeIsolation(
          electronApp,
          page,
          userDataDir,
          !!process.env.QA_FLEET && !process.env.QA_COPY,
        );
        assert.equal(finalRuntime.hasPrinter, false);
        assert.equal(pageErrors.length, 0, `渲染进程出现未捕获异常 (${pageErrors.length} 条)`);
        assert.equal(unexpectedAlerts.length, 0, `出现未预期弹窗 (${unexpectedAlerts.length} 条)`);
      });

      log('=== QA_COPY 副本一致性校验全部通过（0 截图，未输出敏感内容）===');
      return;
    }

    // =========================================================================
    // 模式一：全新用户端到端验收
    // =========================================================================
    log('=== BambuMan 桌面端验收（新用户模式）===');

    await step('1. 启动全新隔离实例、校验 userData/空打印机与空状态', async () => {
      const runtime = await launchDesktopApp();
      assert.equal(runtime.spoolsCount, 0, '全新数据目录初始库存应为空');
      assert.ok(!runtime.info.notice, '全新启动不应出现数据恢复提示');

      await page
        .getByRole('heading', { name: '把第一卷耗材放上来' })
        .waitFor({ state: 'visible', timeout: 10000 });
      await page.getByRole('button', { name: '连接打印机' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '手机扫标签' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '挑颜色入库' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '先看示例' }).waitFor({ state: 'visible' });
      await sleep(450);
      await snap('empty-state');
    });

    if (process.env.QA_CATALOG) {
      page.setDefaultTimeout(5000);
      await clickNav(page, '品牌');
      const search = page.getByPlaceholder(/搜品牌、颜色/);
      const details = page.locator('aside').filter({ hasText: '未入库' }).last();
      for (const [q, label] of [
        ['10502', '圣诞绿'],
        ['PE01009', 'SKU PE01009'],
        ['PC04001', 'SKU PC04001'],
        ['PJ03001', '750 g'],
        ['6938936710233', '条码 6938936710233'],
      ]) {
        await search.fill(q);
        await details.getByText(label, { exact: true }).first().waitFor();
        await sleep(270);
        await snap('catalog-' + q);
      }
      assert.equal(await page.evaluate(async () => (await window.bambuApi.getState()).specs.length), 2260);
      assert.equal(await page.evaluate(async () => (await window.bambuApi.getState()).spools.length), 0);
      console.log('CATALOG PASS');
      return;
    }
    if (process.env.QA_FLEET) {
      page.setDefaultTimeout(5000);
      await page.evaluate(async () => {
        const api = window.bambuApi;
        const s = await api.getState();
        const codes = ['10100', '10502', '10501'];
        for (const [i, slot] of ['AMS 槽位 1', 'AMS 槽位 1 · 2号机', 'AMS 2 槽位 1 · 2号机'].entries()) {
          const { spools } = await api.quickAddBySpecId(s.specs.find((s) => s.colorCode === codes[i]).id);
          await api.assignSpoolToAmsSlot(spools[0].id, slot);
        }
      });
      await page.reload();
      await clickNav(page, '打印机');
      const btn = (name) => page.getByRole('button', { name });
      await page.getByRole('tab', { name: /1号机.*工作间/ }).waitFor();
      await btn(/^AMS 槽位 1 /).waitFor();
      assert.equal(await btn(/槽位 1 · 2号机/).count(), 0);
      await page.getByRole('tab', { name: /2号机.*模型间/ }).click();
      await btn(/^AMS 2 槽位 1 · 2号机/).waitFor();
      assert.equal(await btn(/槽位 1 · 2号机/).count(), 2);
      await sleep(350);
      await page.locator('main').getByText('离线', { exact: true }).waitFor();
      await page.getByText('仅显示库存登记的槽位和余量').waitFor();
      assert.equal(await page.getByText('未登记', { exact: true }).count(), 6);
      await snap('ams-fleet');
      await btn(/添加打印机/).click();
      for (const [placeholder, str] of [
        ['192.168.1.120', '127.0.0.2'],
        ['01P00A...', 'OFFLINEB'],
        ['8 位', '00000000'],
      ]) {
        const input = page.getByPlaceholder(placeholder, { exact: true });
        assert.equal(await input.inputValue(), '');
        await input.fill(str);
      }
      await page.getByText(/已有 2号机/).waitFor();
      await page.getByRole('button', { name: '查看2号机', exact: true }).click();
      assert.equal(
        await page.getByRole('tab', { name: /2号机.*模型间/ }).getAttribute('aria-selected'),
        'true',
      );
      await btn(/添加打印机/).click();
      const field = (key) => page.getByPlaceholder(key, { exact: true });
      await field('192.168.1.120').fill('127.0.0.3');
      await field('01P00A...').fill('offlinea');
      await page.getByText(/已有 1号机/).waitFor();
      assert.ok(await btn('更新地址并连接').isDisabled());
      await field('8 位').fill('00000000');
      assert.ok(await btn('更新地址并连接').isEnabled());
      await field('192.168.1.120').fill('127.0.0.2');
      await page
        .getByRole('alert')
        .filter({ hasText: /该地址已由2号机/ })
        .waitFor();
      assert.ok(await page.getByRole('button', { name: '连接', exact: true }).isDisabled());
      await field('01P00A...').fill('OFFLINEB');
      await page.getByRole('button', { name: '查看2号机', exact: true }).click();
      await btn('连接打印机').click();
      assert.ok(await field('01P00A...').evaluate((el) => el.readOnly));
      assert.equal(await page.getByLabel('本机别名').inputValue(), '模型间');
      await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
      assert.equal((await page.evaluate(() => window.bambuApi.getPrinterStatuses())).length, 2);
      await electronApp.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('printer:identify');
        ipcMain.handle('printer:identify', async (_e, ip) => {
          if (ip === '127.0.0.8') {
            await new Promise((resolve) => setTimeout(resolve, 1150));
            return { serial: 'MOCKOLD7008', deviceName: '上一个地址', modelId: 'N7' };
          }
          return ip === '127.0.0.9'
            ? { serial: 'MOCKNEW9009', deviceName: '工作室 · 彩色机', modelId: 'N7' }
            : null;
        });
      });
      await btn(/添加打印机/).click();
      await field('192.168.1.120').fill('127.0.0.8');
      await sleep(630);
      await field('192.168.1.120').fill('127.0.0.9');
      await page.getByText('工作室 · 彩色机', { exact: true }).waitFor();
      await sleep(1100);
      assert.equal(await field('01P00A...').inputValue(), 'MOCKNEW9009');
      await snap('identified');
      await field('01P00A...').fill('DIFFERENT');
      await page
        .getByRole('alert')
        .filter({ hasText: /序列号与填写内容不符/ })
        .waitFor();
      await field('192.168.1.120').fill('127.0.0.3');
      await page.getByText('未发现设备，可手动填写').waitFor();
      assert.equal(await field('01P00A...').inputValue(), 'DIFFERENT');
      await field('8 位').fill('00000000');
      assert.ok(await page.getByRole('button', { name: '连接', exact: true }).isEnabled());
      assert.equal(pageErrors.length, 0);
      console.log('FLEET UI PASS');
      return;
    }

    await step('2. 点按「先看示例」并截取干净示例库存（用于 README）', async () => {
      await page.getByRole('button', { name: '先看示例' }).click();
      await page
        .getByRole('heading', { name: '把第一卷耗材放上来' })
        .waitFor({ state: 'hidden', timeout: 8000 });
      await page.getByRole('button', { name: '清掉示例' }).waitFor({ state: 'visible', timeout: 8000 });

      const sampleState = await getDbState(page);
      assert.ok(sampleState.spools.length >= 10, `示例库存卷数异常：${sampleState.spools.length}`);
      assert.ok(
        sampleState.spools.every((s) => s.sample === true),
        '示例耗材应全部带 sample 标记',
      );

      // 等提示条自动消失且 3D 料卷弹簧稳定，确保 README 截图干净
      await waitToastsCleared(page, 6000);
      await sleep(900);
      await snap('sample-inventory-flow');

      await page.getByRole('button', { name: /色墙/ }).click();
      await sleep(1100);
      await snap('sample-inventory-wall');
      await page.getByRole('button', { name: '选款入库', exact: true }).click();
      await page.locator('main h1').filter({ hasText: '品牌' }).waitFor();
      await page.locator('aside nav').getByRole('button', { name: '库存', exact: true }).click();

      await page.getByRole('button', { name: /流转/ }).click();
      await sleep(500);
    });

    await step('3. 点按「清掉示例」回到空状态', async () => {
      await page.getByRole('button', { name: '清掉示例' }).click();
      await page
        .getByRole('heading', { name: '把第一卷耗材放上来' })
        .waitFor({ state: 'visible', timeout: 8000 });
      const clearedState = await getDbState(page);
      assert.equal(clearedState.spools.length, 0, '清掉示例后库存应回到 0 卷');
      await sleep(400);
      await snap('cleared-empty');
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await page.getByRole('button', { name: '清掉示例' }).waitFor();
      assert.ok((await getDbState(page)).spools.length >= 10);
      await page.getByRole('button', { name: '清掉示例' }).click();
      await page.getByRole('heading', { name: '把第一卷耗材放上来' }).waitFor();
    });

    await step('4. 从空状态点「挑颜色入库」并在品牌页挑色入库', async () => {
      await page.getByRole('button', { name: '挑颜色入库' }).click();
      await pollUntil(
        async () => (await page.locator('main h1').first().textContent())?.trim() === '品牌',
        6000,
        80,
        '未跳转到品牌页',
      );

      // 选拓竹绿 (10501)，放入 1号防潮箱，带料盘入库 1 卷
      const greenChip = page.locator('button[data-spec="bambu-10501"]');
      await greenChip.waitFor({ state: 'visible', timeout: 8000 });
      await greenChip.click();

      const sidePanel = page.locator('main aside');
      await sidePanel.getByText('10501', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
      await sidePanel.locator('select[aria-label="放在哪里"]').selectOption('1号防潮箱');
      const spoolBtn = sidePanel.locator('button', { hasText: '带料盘' }).first();
      await spoolBtn.hover();
      await sidePanel.getByText('10501', { exact: false }).waitFor({ state: 'visible', timeout: 3000 });
      await spoolBtn.click();

      await pollUntil(
        async () => (await getDbState(page)).spools.length === 1,
        5000,
        100,
        '拓竹绿入库未写入数据库',
      );

      // 再选哑光炭黑 (11101)，补充装入库 1 卷
      const blackChip = page.locator('button[data-spec="bambu-11101"]');
      await blackChip.waitFor({ state: 'visible', timeout: 8000 });
      await blackChip.click();
      await sidePanel.getByText('11101', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
      const refillBtn = sidePanel.locator('button', { hasText: '补充装' }).first();
      await refillBtn.hover();
      await sidePanel.getByText('11101', { exact: false }).waitFor({ state: 'visible', timeout: 3000 });
      await refillBtn.click();

      const afterCatalog = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.spools.length === 2 ? st : null;
        },
        5000,
        100,
        '第二卷颜色入库未写入数据库',
      );
      assert.ok(
        afterCatalog.spools.some(
          (s) => s.specId === 'bambu-10501' && s.format === 'spool' && s.location === '1号防潮箱',
        ),
        '未找到预期的拓竹绿带料盘记录',
      );
      assert.ok(
        afterCatalog.spools.some((s) => s.specId === 'bambu-11101' && s.format === 'refill'),
        '未找到预期的炭黑补充装记录',
      );
      await sleep(350);
      await snap('catalog-add-color');
    });

    await step('5. ⌘K 色号快捷入库（10100 x2）', async () => {
      const dialog = await openCommandPaletteViaShortcut(page);
      const input = dialog.locator('input[aria-label="色号或颜色名"]');
      await input.fill('40');
      await input.press('Enter');
      await sleep(250);
      assert.equal((await getDbState(page)).spools.length, 2, '40 不能加入 040');
      await input.fill('10100 x2');
      await dialog.getByText('玉石白', { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 });
      await input.press('Enter');

      await dialog
        .getByText('本次已入库 2 卷', { exact: false })
        .waitFor({ state: 'visible', timeout: 5000 });
      const afterCmd = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.spools.length === 4 ? st : null;
        },
        5000,
        100,
        '⌘K 入库后卷数应为 4',
      );
      const jadeWhiteCount = afterCmd.spools.filter((s) => s.specId === 'bambu-10100').length;
      assert.equal(jadeWhiteCount, 2, `期望玉石白入库 2 卷，实际 ${jadeWhiteCount} 卷`);

      await sleep(300);
      await snap('command-palette-add');

      await dialog.getByRole('button', { name: '完成' }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    });

    await step('6. 收纳页核对货架与库存卷数', async () => {
      await clickNav(page, '收纳');
      assert.equal((await page.locator('main h1').first().textContent())?.trim(), '收纳');
      await page.locator('main header').getByText('4 卷').waitFor({ state: 'visible', timeout: 5000 });
      await page
        .locator('main h2')
        .getByRole('button', { name: '重命名 1号防潮箱', exact: true })
        .waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('main').getByText('拓竹绿').first().waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('main').getByText('玉石白').first().waitFor({ state: 'visible', timeout: 5000 });
      await sleep(400);
      await snap('spools-storage');
    });

    await step('7. 品牌页切换第三方品牌目录', async () => {
      await clickNav(page, '品牌');
      assert.equal((await page.locator('main h1').first().textContent())?.trim(), '品牌');

      const sunluTab = page.locator('button[data-brand="sunlu"]');
      const targetTab = (await sunluTab.count()) > 0 ? sunluTab : page.locator('button[data-brand]').nth(1);
      await targetTab.click();
      await pollUntil(
        async () => (await targetTab.getAttribute('aria-pressed')) === 'true',
        5000,
        80,
        '切换第三方品牌标签超时',
      );
      const swatchCount = await page.locator('button[data-spec]').count();
      assert.ok(swatchCount > 0, '切换第三方品牌后未显示颜色色片');
      await sleep(350);
      await snap('brands-catalog');
    });

    const qaModelPath = path.join(fixturesDir, 'qa-model.3mf');
    const remappedModelPath = path.join(fixturesDir, 'qa-model-remapped.3mf');

    await step('8. 配色页打开本地 zip 生成的带色 3MF 并校验配色与导出', async () => {
      buildColoredThreeMf(qaModelPath);

      await clickNav(page, '配色');
      assert.equal((await page.locator('main h1').first().textContent())?.trim(), '配色');
      await page
        .getByRole('heading', { name: '拖一个多色模型进来' })
        .waitFor({ state: 'visible', timeout: 5000 });

      const beforeStats = await getMockStats(electronApp);
      await queueOpenDialog(electronApp, [qaModelPath]);
      await clickOpenThreeMfButton(page);

      await pollUntil(
        async () => (await page.locator('input[aria-label="部位名称"]').count()) === 3,
        modelTimeout,
        100,
        '3MF 解析未生成 3 个配色槽位',
      );
      const afterOpenStats = await getMockStats(electronApp);
      assert.equal(afterOpenStats.openCount, beforeStats.openCount + 1, '应通过模拟 dialog 打开 3MF');

      await page
        .locator('main header')
        .getByText('qa-model.3mf')
        .waitFor({ state: 'visible', timeout: 5000 });
      await page.getByRole('button', { name: '导出 .3mf' }).waitFor({ state: 'visible', timeout: 5000 });
      await sleep(900);
      await snap('palette-3mf');

      // 验证导出替换配色后的 .3mf
      await waitToastsCleared(page);
      await queueSaveDialog(electronApp, remappedModelPath);
      await page.getByRole('button', { name: '导出 .3mf' }).click();
      const before = fs.readFileSync(qaModelPath);
      const started = Date.now();
      await page.getByRole('button', { name: '仅改颜色并另存' }).click();
      await page.getByText(/副本颜色已核对/).waitFor({ timeout: modelTimeout });
      log('  3MF 导出与回读 ' + (Date.now() - started) + ' ms');
      assert.ok(before.equals(fs.readFileSync(qaModelPath)), '原模型发生变化');
      const project = (file) =>
        JSON.parse(
          execFileSync('/usr/bin/unzip', ['-p', file, 'Metadata/project_settings.config'], {
            encoding: 'utf8',
          }),
        );
      const source = project(qaModelPath),
        copy = project(remappedModelPath);
      assert.notDeepEqual(copy.filament_colour, source.filament_colour);
      assert.equal(copy.filament_colour.length, source.filament_colour.length);
      assert.deepEqual({ ...copy, filament_colour: source.filament_colour }, source);
    });

    await step('9. AMS 未连接状态检查（不连接打印机、不触碰后台开关）', async () => {
      await clickNav(page, '打印机');
      assert.equal((await page.locator('main h1').first().textContent())?.trim(), '打印机');
      await page
        .locator('main header')
        .getByText('未连接', { exact: false })
        .waitFor({ state: 'visible', timeout: 5000 });
      await page
        .getByRole('heading', { name: '连接打印机，查看槽位和余量' })
        .waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByRole('button', { name: /槽位 \d/ }).count(),
        0,
        '未读取设备时不应显示虚构槽位',
      );
      await page.getByRole('button', { name: '连接打印机' }).waitFor({ state: 'visible' });

      const printerStatus = await page.evaluate(() => window.bambuApi.getPrinterStatus());
      assert.equal(printerStatus.connectionState, 'disconnected', 'AMS 页打印机状态应为 disconnected');
      await sleep(450);
      await snap('ams-disconnected');
    });

    await step('10. 设置页检查', async () => {
      await clickNav(page, '设置');
      assert.equal((await page.locator('main h1').first().textContent())?.trim(), '设置');
      await page.getByRole('button', { name: '数据与备份', exact: true }).click();
      await page.getByRole('button', { name: '导出备份' }).waitFor({ state: 'visible', timeout: 5000 });
      await page.getByRole('button', { name: '从备份恢复' }).waitFor({ state: 'visible', timeout: 5000 });
      await page.getByRole('button', { name: '数据来源和许可' }).waitFor({ state: 'visible', timeout: 5000 });
      await sleep(350);
      await snap('settings');
    });

    await step('11. 导出备份 → 变更数据 → 从备份恢复与数据库断言', async () => {
      const beforeExport = await getDbState(page);
      assert.equal(beforeExport.spools.length, 4, '导出前库存应为 4 卷');

      const backupPath = path.join(fixturesDir, 'qa-backup.json');
      await waitToastsCleared(page);
      await queueSaveDialog(electronApp, backupPath);
      await page.getByRole('button', { name: '导出备份' }).click();

      await pollUntil(
        async () => fs.existsSync(backupPath) && fs.statSync(backupPath).size > 100,
        8000,
        100,
        '备份文件未成功导出',
      );
      const exportedData = JSON.parse(fs.readFileSync(backupPath, 'utf-8'));
      assert.equal(exportedData.app, 'BambuMan', '导出备份缺少应用标识');
      assert.equal(exportedData.schemaVersion, 2, '导出备份 schemaVersion 应为 2');
      assert.equal(exportedData.spools.length, beforeExport.spools.length, '导出备份 spools 数量不符');
      assert.ok(!exportedData.settings?.printer?.accessCode, '导出备份绝不能含打印机访问码');

      // 通过 ⌘K 新增 1 卷制造差异，确保恢复真正生效
      const palette = await openCommandPaletteViaShortcut(page);
      const input = palette.locator('input[aria-label="色号或颜色名"]');
      await input.fill('10501');
      await palette
        .getByText('拓竹绿', { exact: false })
        .first()
        .waitFor({ state: 'visible', timeout: 5000 });
      await input.press('Enter');
      await palette.getByRole('button', { name: '完成' }).click();
      await palette.waitFor({ state: 'hidden', timeout: 5000 });

      const mutated = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.spools.length === beforeExport.spools.length + 1 ? st : null;
        },
        5000,
        100,
        '变更数据未生效',
      );
      assert.equal(mutated.spools.length, 5);

      // 先看预览并取消。二次确认后才允许替换库存。
      await waitToastsCleared(page);
      const pick = async (response) => {
        await queueOpenDialog(electronApp, [backupPath]);
        const expected = await electronApp.evaluate((_, choice) => {
          const m = globalThis.__qaMocks;
          m.confirmQueue.push(choice);
          return m.confirmations.length + 1;
        }, response);
        await page.getByRole('button', { name: '从备份恢复' }).click();
        const preview = await pollUntil(
          async () => electronApp.evaluate((_, i) => globalThis.__qaMocks.confirmations[i], expected - 1),
          5000,
          100,
          '未显示备份预览',
        );
        assert.equal(preview.defaultId, 0);
        assert.ok(preview.detail.includes('5 → 4') && preview.detail.includes('before-restore-'));
      };
      const connected = await page.evaluate(async () => (await window.bambuApi.startCompanion()).running);
      assert.equal(connected, true);
      await pick(0);
      assert.equal((await getDbState(page)).spools.length, 5);
      assert.equal(
        await page.evaluate(async () => (await window.bambuApi.getCompanionStatus()).running),
        true,
      );
      await pick(1);

      const afterRestore = await pollUntil(
        async () => {
          const st = await getDbState(page);
          return st.spools.length === beforeExport.spools.length ? st : null;
        },
        8000,
        100,
        '恢复备份后库存卷数未还原',
      );

      await pollUntil(
        async () => page.evaluate(async () => !(await window.bambuApi.getCompanionStatus()).running),
        5000,
        100,
        '恢复备份后旧配对仍然可用',
      );

      // 数据库一致性深度断言
      const pickSpoolCore = (spools) =>
        spools
          .map((s) => ({
            id: s.id,
            specId: s.specId,
            status: s.status,
            format: s.format,
            remainingG: s.remainingG,
            initialWeightG: s.initialWeightG,
            location: s.location,
            purchasedAt: s.purchasedAt,
          }))
          .sort((a, b) => a.id.localeCompare(b.id));

      assert.deepEqual(
        pickSpoolCore(afterRestore.spools),
        pickSpoolCore(beforeExport.spools),
        '恢复后 spools 数据与导出前不一致',
      );
      assert.deepEqual(
        afterRestore.settings.locations,
        beforeExport.settings.locations,
        '恢复后位置列表不一致',
      );
      assert.equal(
        afterRestore.settings.lowStockThresholdG,
        beforeExport.settings.lowStockThresholdG,
        '恢复后低库存阈值不一致',
      );

      // 校验磁盘上的 user-data.json 与恢复前快照
      const diskUserData = JSON.parse(fs.readFileSync(path.join(userDataDir, 'user-data.json'), 'utf-8'));
      assert.equal(diskUserData.schemaVersion, 2);
      assert.equal(diskUserData.spools.length, beforeExport.spools.length, '磁盘 user-data.json 卷数不符');
      const backupsDir = path.join(userDataDir, 'backups');
      assert.ok(
        fs.existsSync(backupsDir) && fs.readdirSync(backupsDir).some((f) => f.startsWith('before-restore-')),
        '恢复前未留存 before-restore 自动快照',
      );

      await sleep(350);
      await snap('settings-backup-restored');
    });

    await step('12. 第三方数据说明按钮（拦截 shell.openPath 仅验存在与内容）', async () => {
      await clearShellOpenPathCalls(electronApp);
      const noticesBtn = page.getByRole('button', { name: '数据来源和许可' });
      await noticesBtn.scrollIntoViewIfNeeded();
      await noticesBtn.click();

      const openedPaths = await pollUntil(
        async () => {
          const stats = await getMockStats(electronApp);
          return stats.shellOpenPathCalls.length > 0 ? stats.shellOpenPathCalls : null;
        },
        5000,
        100,
        '点击「数据来源和许可」未触发 shell.openPath',
      );

      const noticesPath = openedPaths[openedPaths.length - 1];
      assert.equal(
        path.basename(noticesPath),
        'THIRD_PARTY_NOTICES.md',
        '打开的目标文件名应为 THIRD_PARTY_NOTICES.md',
      );
      assert.ok(fs.existsSync(noticesPath), 'THIRD_PARTY_NOTICES.md 文件在打包目录中不存在');
      const content = fs.readFileSync(noticesPath, 'utf-8');
      assert.ok(content.includes('第三方数据说明'), '说明文件缺少「第三方数据说明」标题');
      assert.ok(content.includes('Open Filament Database'), '说明文件缺少 Open Filament Database 来源');
      assert.ok(content.includes('SpoolmanDB'), '说明文件缺少 SpoolmanDB 来源');
      assert.ok(content.includes('MIT'), '说明文件缺少 MIT 许可声明');
      log(`  已验证 THIRD_PARTY_NOTICES.md 存在且内容完整 (${Buffer.byteLength(content, 'utf-8')} 字节)`);

      await page.getByRole('button', { name: '查看源码' }).click();
      const link = await pollUntil(
        () => electronApp.evaluate(() => globalThis.__qaMocks.shellOpenExternalCalls.at(-1)),
        5000,
        100,
        '未打开对应版本的源码',
      );
      assert.equal(link, 'https://github.com/akazyp/BambuMan/tree/v' + require('../package.json').version);
      await snap('settings-notices');
    });

    await step('13. 手机弹窗自动启动局域网服务（遮罩二维码，不截二维码）', async () => {
      const statusBefore = await page.evaluate(() => window.bambuApi.getCompanionStatus());
      assert.equal(statusBefore.running, false, '打开手机弹窗前局域网服务不应预先启动');

      await page.locator('aside button[title="手机扫码"]').click();
      const phoneDialog = page.locator('[role="dialog"]', { hasText: '手机扫码' });
      await phoneDialog.waitFor({ state: 'visible', timeout: 8000 });

      const statusAfter = await pollUntil(
        async () => {
          const st = await page.evaluate(() => window.bambuApi.getCompanionStatus());
          return st && st.running ? st : null;
        },
        10000,
        150,
        '手机弹窗未自动启动局域网伴侣服务',
      );

      // 仅校验结构与协议，绝不打印 IP、URL、token 或 qrDataUrl
      assert.equal(statusAfter.running, true);
      assert.ok(typeof statusAfter.port === 'number' && statusAfter.port > 0, '伴侣服务端口无效');
      assert.equal(statusAfter.protocol, 'https', '伴侣服务应使用 HTTPS');
      assert.ok(
        typeof statusAfter.token === 'string' && statusAfter.token.length >= 16,
        '伴侣服务 token 无效',
      );
      assert.ok(
        typeof statusAfter.qrDataUrl === 'string' &&
          statusAfter.qrDataUrl.startsWith('data:image/png;base64,'),
        '伴侣服务未生成二维码图片数据',
      );
      log(`  伴侣服务已自动启动（协议: ${statusAfter.protocol}，二维码数据已生成但已省略输出）`);

      const qrImg = phoneDialog.locator('img[alt="连接二维码"]');
      await qrImg.waitFor({ state: 'visible', timeout: 8000 });
      const qrLoaded = await qrImg.evaluate((img) => img.complete && img.naturalWidth > 0);
      assert.equal(qrLoaded, true, '二维码图片未完成渲染');

      // 确认「连不上？」详情折叠，避免露出局域网地址
      const help = phoneDialog.getByRole('button', { name: '连不上？', exact: true });
      assert.equal(await help.getAttribute('aria-expanded'), 'false', '「连不上？」默认应为折叠状态');
      assert.equal(await phoneDialog.getByLabel('局域网地址').count(), 0);

      // 双重遮罩二维码区域后截图（绝不截入二维码像素）
      const qrBox = qrImg.locator('..');
      await qrBox.evaluate((box) => {
        box.dataset.qaOrigBg = box.style.backgroundColor;
        box.style.backgroundColor = '#181a1f';
        const img = box.querySelector('img');
        if (img) {
          img.dataset.qaOrigVis = img.style.visibility;
          img.style.visibility = 'hidden';
        }
      });
      try {
        await waitToastsCleared(page);
        await sleep(350);
        await snap('phone-modal-masked', { mask: [qrBox], maskColor: '#181a1f' });
        const formatGroup = phoneDialog.getByRole('group', { name: '默认形式' });
        await formatGroup.waitFor({ state: 'visible' });
        await phoneDialog.getByRole('button', { name: /^查库存/ }).click();
        await formatGroup.waitFor({ state: 'hidden' });
        await phoneDialog.getByRole('button', { name: /^入库/ }).click();
        await formatGroup.waitFor({ state: 'visible' });
      } finally {
        await qrBox.evaluate((box) => {
          box.style.backgroundColor = box.dataset.qaOrigBg || '';
          delete box.dataset.qaOrigBg;
          const img = box.querySelector('img');
          if (img) {
            img.style.visibility = img.dataset.qaOrigVis || '';
            delete img.dataset.qaOrigVis;
          }
        });
      }

      await phoneDialog.locator('button[aria-label="关闭"]').click();
      await phoneDialog.waitFor({ state: 'hidden', timeout: 5000 });
    });

    await step('14. 制造错误并校验中文指引（不得暴露系统报错、错误码或路径）', async () => {
      const corruptBackupPath = path.join(fixturesDir, 'corrupt-backup.json');
      const wrongStructBackupPath = path.join(fixturesDir, 'wrong-structure.json');
      const corrupt3mfPath = path.join(fixturesDir, 'corrupt-model.3mf');
      const missing3mfPath = path.join(fixturesDir, 'missing-model.3mf');
      const readonlyDir = path.join(fixturesDir, 'readonly-dir');

      fs.writeFileSync(corruptBackupPath, '{broken_backup_content,,,[', 'utf-8');
      fs.writeFileSync(wrongStructBackupPath, JSON.stringify({ hello: 'not-a-backup' }), 'utf-8');
      fs.writeFileSync(corrupt3mfPath, 'this is not a valid 3mf zip archive', 'utf-8');
      fs.mkdirSync(readonlyDir, { recursive: true });
      fs.chmodSync(readonlyDir, 0o500);

      const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
      const unwritableBackupPath = isRoot
        ? path.join(fixturesDir, 'nonexistent-dir', 'backup.json')
        : path.join(readonlyDir, 'backup.json');
      const unwritable3mfPath = isRoot
        ? path.join(fixturesDir, 'nonexistent-dir', 'out.3mf')
        : path.join(readonlyDir, 'out.3mf');

      let runTmpReal = runTmpDir;
      try {
        runTmpReal = fs.realpathSync(runTmpDir);
      } catch {
        // ignore
      }
      const forbiddenFragments = Array.from(
        new Set([runTmpDir, runTmpReal, fixturesDir, userDataDir, path.basename(runTmpDir)]),
      );

      // 14a) 损坏备份文件
      await clickNav(page, '设置');
      await page.getByRole('button', { name: '数据与备份', exact: true }).click();
      const spoolsBeforeErrors = (await getDbState(page)).spools.length;

      await queueOpenDialog(electronApp, [corruptBackupPath]);
      const errCorruptBackup = await triggerAndVerifyError(
        page,
        async () => {
          await page.getByRole('button', { name: '从备份恢复' }).click();
        },
        '损坏备份文件恢复',
        forbiddenFragments,
      );
      log(`  [错误校验] 损坏备份提示: ${errCorruptBackup}`);
      assert.equal((await getDbState(page)).spools.length, spoolsBeforeErrors, '损坏备份不应改动现有数据');
      await snap('error-corrupt-backup');

      // 14b) 结构不对的备份文件
      await queueOpenDialog(electronApp, [wrongStructBackupPath]);
      const errWrongBackup = await triggerAndVerifyError(
        page,
        async () => {
          await page.getByRole('button', { name: '从备份恢复' }).click();
        },
        '结构无效备份恢复',
        forbiddenFragments,
      );
      log(`  [错误校验] 非备份文件提示: ${errWrongBackup}`);
      assert.equal((await getDbState(page)).spools.length, spoolsBeforeErrors, '无效备份不应改动现有数据');

      // 14c) 不可写路径导出备份
      await queueSaveDialog(electronApp, unwritableBackupPath);
      const errUnwritableBackup = await triggerAndVerifyError(
        page,
        async () => {
          await page.getByRole('button', { name: '导出备份' }).click();
        },
        '不可写路径导出备份',
        forbiddenFragments,
      );
      log(`  [错误校验] 不可写导出备份提示: ${errUnwritableBackup}`);
      await snap('error-unwritable-export');

      // 14d) 不存在的 3MF 文件
      await clickNav(page, '配色');
      await queueOpenDialog(electronApp, [missing3mfPath]);
      const errMissing3mf = await triggerAndVerifyError(
        page,
        async () => {
          await clickOpenThreeMfButton(page);
        },
        '打开不存在的 3MF',
        forbiddenFragments,
      );
      log(`  [错误校验] 不存在 3MF 提示: ${errMissing3mf}`);
      await snap('error-missing-3mf');

      // 14e) 损坏的 3MF 文件
      await queueOpenDialog(electronApp, [corrupt3mfPath]);
      const errCorrupt3mf = await triggerAndVerifyError(
        page,
        async () => {
          await clickOpenThreeMfButton(page);
        },
        '打开损坏的 3MF',
        forbiddenFragments,
      );
      log(`  [错误校验] 损坏 3MF 提示: ${errCorrupt3mf}`);
      await snap('error-corrupt-3mf');

      // 14f) 不可写路径导出 3MF（先重新加载合法 3MF）
      await waitToastsCleared(page);
      await queueOpenDialog(electronApp, [qaModelPath]);
      await clickOpenThreeMfButton(page);
      await page
        .getByRole('button', { name: '导出 .3mf' })
        .waitFor({ state: 'visible', timeout: modelTimeout });

      await queueSaveDialog(electronApp, unwritable3mfPath);
      const errUnwritable3mf = await triggerAndVerifyError(
        page,
        async () => {
          await page.getByRole('button', { name: '导出 .3mf' }).click();
          await page.getByRole('button', { name: '仅改颜色并另存' }).click();
        },
        '不可写路径导出 3MF',
        forbiddenFragments,
      );
      log(`  [错误校验] 不可写导出 3MF 提示: ${errUnwritable3mf}`);
      await snap('error-unwritable-3mf-export');
    });

    await step('15. 最终隔离与无异常复核', async () => {
      const finalRuntime = await verifyRuntimeIsolation(
        electronApp,
        page,
        userDataDir,
        !!process.env.QA_FLEET && !process.env.QA_COPY,
      );
      assert.equal(finalRuntime.hasPrinter, false);
      const stats = await getMockStats(electronApp);
      assert.equal(stats.shellOpenExternalCallsCount, 1, '仅允许前面已核对的源码链接调用，外部打开均已拦截');
      assert.equal(pageErrors.length, 0, `渲染进程存在未捕获异常: ${pageErrors.join(' | ')}`);
      assert.equal(unexpectedAlerts.length, 0, `存在未预期 alert 弹窗: ${unexpectedAlerts.join(' | ')}`);
    });

    log(`=== 新用户端到端验收全部通过！共生成 ${shotFiles.length} 张顺序截图，输出目录: ${outDirTag} ===`);
  } catch (err) {
    logErr(`✗ 失败步骤 [${currentStep}]: ${sanitize(err)}`);
    if (allowScreenshots && page && !page.isClosed()) {
      try {
        const failShot = await snap('failure');
        if (failShot) logErr(`  已保存失败现场截图: ${failShot} (${outDirTag})`);
      } catch {
        // 截屏失败不影响退出
      }
    }
    process.exitCode = 1;
  } finally {
    await closeApp(electronApp);
    safeRmDir(runTmpDir);
    process.exit(process.exitCode ?? 0);
  }
}

void main();
