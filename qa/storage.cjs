#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  assertFriendlyChineseError,
  closeApp,
  createSanitizer,
  installMainProcessMocks,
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

const EXPECTED_LOCAL_NETWORK_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork';

async function getDbState(page) {
  return page.evaluate(() => window.bambuApi.getState());
}

function readAppLog(userDataDir) {
  const logPath = path.join(userDataDir, 'logs', 'app.log');
  if (!fs.existsSync(logPath)) return '';
  return fs.readFileSync(logPath, 'utf-8');
}

async function main() {
  const appBin = path.resolve(process.env.APP_BIN || require('electron'));
  const runTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-storage-'));
  const userDataDir = path.join(runTmpDir, 'userdata');
  const exportDir = path.join(runTmpDir, 'exports');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });

  const sanitize = createSanitizer({
    sensitivePaths: [
      [runTmpDir, '<RUN_TMP>'],
      [userDataDir, '<USER_DATA>'],
      [exportDir, '<EXPORTS>'],
      [appBin, '<APP_BIN>'],
    ],
  });
  const log = (msg) => console.log(`[qa:storage] ${sanitize(msg)}`);
  const logErr = (msg) => console.error(`[qa:storage] ${sanitize(msg)}`);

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
    let targetSpecId = '';

    await step('1. 隔离空库启动 BambuMan 并校验运行时隔离与名称/菜单', async () => {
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

      const identity = await electronApp.evaluate(({ app, Menu }) => {
        const menu = Menu.getApplicationMenu();
        const firstMenuItem = menu?.items?.[0];
        return {
          appName: app.name,
          appMenuLabel: firstMenuItem?.label ?? null,
        };
      });
      assert.equal(identity.appName, 'BambuMan', `app.name 应为 BambuMan，实际为 ${identity.appName}`);
      assert.equal(
        identity.appMenuLabel,
        'BambuMan',
        `应用菜单名应为 BambuMan，实际为 ${identity.appMenuLabel}`,
      );

      const initState = await getDbState(page);
      assert.ok(Array.isArray(initState.specs) && initState.specs.length > 0, '内置规格目录不应为空');
      targetSpecId = initState.specs[0].id;
    });

    await step('2. 拦截 shell.openExternal 验证本地网络设置链接', async () => {
      await electronApp.evaluate(() => {
        globalThis.__qaMocks.shellOpenExternalCalls = [];
      });

      await page.evaluate(() => window.bambuApi.openLocalNetworkSettings());

      const externalCalls = await electronApp.evaluate(() => [
        ...globalThis.__qaMocks.shellOpenExternalCalls,
      ]);
      assert.equal(externalCalls.length, 1, `openExternal 应仅被调用 1 次，实际 ${externalCalls.length} 次`);
      assert.equal(
        externalCalls[0],
        EXPECTED_LOCAL_NETWORK_URL,
        'openLocalNetworkSettings 打开的链接与预期不一致',
      );
    });

    await step('3. 临时数据目录只读时入库失败无幽灵卷，恢复后正常入库 1 卷并核对磁盘与日志', async () => {
      const logBefore = readAppLog(userDataDir);
      const userDataFile = path.join(userDataDir, 'user-data.json');

      fs.chmodSync(userDataDir, 0o500);
      try {
        const failRes = await page.evaluate(async (specId) => {
          try {
            await window.bambuApi.quickAddBySpecId(specId);
            return { ok: true, message: '' };
          } catch (err) {
            return { ok: false, message: err instanceof Error ? err.message : String(err) };
          }
        }, targetSpecId);

        assert.equal(failRes.ok, false, '数据目录只读时 quickAddBySpecId 必须失败');
        assert.ok(failRes.message.length > 0, '失败时应返回错误提示');

        await page.keyboard.press('Meta+k');
        const input = page.getByLabel('色号或颜色名');
        await input.fill('10100 x2');
        await input.press('Enter');
        await page.locator('.toasts > div').last().waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(await page.getByText(/本次已入库/).count(), 0, '写入失败不应显示成功回执');
        assert.equal(await input.inputValue(), '10100 x2', '失败保留输入');
        await input.press('Escape');
        const stateAfterFail = await getDbState(page);
        assert.equal(stateAfterFail.spools.length, 0, '写入失败后 getState 不得残留幽灵卷');

        if (fs.existsSync(userDataFile)) {
          const diskAfterFail = JSON.parse(fs.readFileSync(userDataFile, 'utf-8'));
          assert.equal((diskAfterFail.spools || []).length, 0, '写入失败后磁盘库存应仍为 0');
        }
      } finally {
        fs.chmodSync(userDataDir, 0o700);
      }

      const logAfterFail = readAppLog(userDataDir);
      assert.ok(
        logAfterFail.length > logBefore.length && logAfterFail.includes('db:quickAddBySpecId'),
        '应用日志应记录 db:quickAddBySpecId 写入失败',
      );

      const added = await page.evaluate((specId) => window.bambuApi.quickAddBySpecId(specId), targetSpecId);
      assert.ok(
        added &&
          Array.isArray(added.spools) &&
          added.spools.length === 1 &&
          added.spools[0].specId === targetSpecId,
        '恢复写权限后入库应成功且返回 1 卷',
      );

      const stateAfterAdd = await getDbState(page);
      assert.equal(stateAfterAdd.spools.length, 1, '恢复写权限后库存应仅增加 1 卷');
      assert.equal(stateAfterAdd.spools[0].specId, targetSpecId, '入库规格 ID 与预期不符');

      assert.ok(fs.existsSync(userDataFile), '恢复写权限并入库后应落盘 user-data.json');
      const diskAfterAdd = JSON.parse(fs.readFileSync(userDataFile, 'utf-8'));
      assert.equal((diskAfterAdd.spools || []).length, 1, '磁盘持久化库存应为 1 卷');
      assert.equal(diskAfterAdd.spools[0].specId, targetSpecId, '磁盘持久化规格 ID 与预期不符');
    });

    await step('4. queueSaveDialog 模拟导出：只读失败保留原内容，恢复后正常导出含正确库存', async () => {
      const exportFilePath = path.join(exportDir, 'existing-backup.json');
      const originalContent = JSON.stringify({ sentinel: 'bambuman-qa-original-backup', spools: [] });
      fs.writeFileSync(exportFilePath, originalContent, { encoding: 'utf-8', mode: 0o600 });

      const logBeforeExport = readAppLog(userDataDir);

      fs.chmodSync(exportFilePath, 0o400);
      fs.chmodSync(exportDir, 0o500);
      try {
        await queueSaveDialog(electronApp, exportFilePath);
        const failExport = await page.evaluate(() => window.bambuApi.exportJson());
        assert.equal(failExport.ok, false, '导出目录与目标文件只读时 exportJson 必须失败');
        assert.notEqual(failExport.cancelled, true, '只读失败不应被视为用户取消');
        assertFriendlyChineseError(failExport.error, '只读目录导出备份', [runTmpDir, exportDir]);

        const afterFailContent = fs.readFileSync(exportFilePath, 'utf-8');
        assert.equal(afterFailContent, originalContent, '导出失败时必须保留原文件内容');
      } finally {
        fs.chmodSync(exportDir, 0o700);
        fs.chmodSync(exportFilePath, 0o600);
      }

      const logAfterExportFail = readAppLog(userDataDir);
      assert.ok(
        logAfterExportFail.length > logBeforeExport.length && logAfterExportFail.includes('data:exportJson'),
        '应用日志应记录 data:exportJson 导出失败',
      );

      await queueSaveDialog(electronApp, exportFilePath);
      const okExport = await page.evaluate(() => window.bambuApi.exportJson());
      assert.equal(okExport.ok, true, '恢复写权限后 exportJson 应成功');

      const exported = JSON.parse(fs.readFileSync(exportFilePath, 'utf-8'));
      assert.ok(Array.isArray(exported.spools), '导出文件应包含 spools 数组');
      assert.equal(exported.spools.length, 1, '导出文件库存数量应为 1 卷');
      assert.equal(exported.spools[0].specId, targetSpecId, '导出文件库存规格 ID 与预期不符');
    });

    await step('5. 最终隔离状态与渲染异常检查', async () => {
      const finalRuntime = await verifyRuntimeIsolation(electronApp, page, userDataDir);
      assert.equal(finalRuntime.hasPrinter, false);
      assert.equal(finalRuntime.spoolsCount, 1);
      assert.equal(pageErrors.length, 0, `渲染进程出现未捕获异常 (${pageErrors.length} 条)`);
    });

    log('=== 存储隔离与容错验收全部通过 ===');
  } catch (err) {
    logErr(`✗ 验收失败（步骤：${currentStep}）：${sanitize(err)}`);
    process.exitCode = 1;
  } finally {
    await closeApp(electronApp);
    safeRmDir(runTmpDir);
  }
}

main();
