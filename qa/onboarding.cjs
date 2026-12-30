'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const {
  closeApp,
  createSanitizer,
  installMainProcessMocks,
  safeRmDir,
  verifyRuntimeIsolation,
} = require('./helpers.cjs');

const sanitize = createSanitizer();
const settingsUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork';
const networkMessage = '无法访问打印机，请检查本地网络权限和打印机所在的网络。';

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-setup-'));
  const env = { ...process.env, BAMBUMAN_QA_LOOPBACK: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV_SERVER_URL;
  let app;
  try {
    app = await electron.launch({
      executablePath: env.APP_BIN || require('electron'),
      args: [...(env.APP_BIN ? [] : [process.cwd()]), '--user-data-dir=' + dir],
      env,
      timeout: 120000,
    });
    const page = await app.firstWindow({ timeout: 60000 });
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(sanitize(e)));
    page.setDefaultTimeout(12000);
    await page.locator('aside nav').waitFor();
    await installMainProcessMocks(app);
    const { info, spoolsCount } = await verifyRuntimeIsolation(app, page, dir);
    assert.equal(spoolsCount, 0);
    const mac = await app.evaluate(() => ({
      major: parseInt(process.getSystemVersion(), 10),
      arch: process.arch,
    }));
    const appName = env.APP_BIN ? 'BambuMan' : 'BambuMan 开发版';
    assert.equal(info.localNetworkApp, mac.major >= 15 ? appName : undefined);
    console.log('Onboarding: macOS ' + mac.major + ', ' + mac.arch + ', isolated ' + appName);
    const dialog = page.getByRole('dialog');
    const button = (name, target = page) => target.getByRole('button', { name, exact: true }).first();
    const settings = button('打开「本地网络」设置', dialog);
    const shellCalls = () => app.evaluate(() => globalThis.__qaMocks.shellOpenExternalCalls);
    const mock = (values) =>
      app.evaluate((_e, updates) => Object.assign(globalThis.__scenario, updates), values);
    const shot = async (file) => {
      if (!env.QA_OUT) return;
      await page.locator('.toasts > div').first().waitFor({ state: 'hidden' });
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth > innerWidth ||
          [...document.querySelectorAll('[role="dialog"], [role="dialog"] .overflow-y-auto')].some(
            (el) => el.scrollWidth > el.clientWidth + 1,
          ),
      );
      assert.equal(overflow, false, file + ' 出现横向溢出');
      await page.screenshot({
        path: path.join(env.QA_OUT, file + '.png'),
        scale: 'css',
        animations: 'disabled',
        mask: [
          page.getByAltText('连接二维码'),
          dialog.getByLabel('局域网地址').filter({ hasNot: page.locator('option[disabled]') }),
          dialog.locator('.select-text'),
        ],
        maskColor: '#283039',
      });
    };

    // All network attempts below are synthetic. The regular desktop and phone suites
    // separately exercise the real HTTPS session bound to 127.0.0.1.
    await app.evaluate(({ BrowserWindow, ipcMain, shell }, message) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setContentSize(1050, 700);
      const s = (globalThis.__scenario = {
        network: message,
        paired: 0,
        discovered: 0,
        starts: 0,
        jump: 'reject',
        phone: 'offline',
      });
      shell.openExternal = async (url) => {
        globalThis.__qaMocks.shellOpenExternalCalls.push(url);
        if (s.jump === 'reject') throw new Error('mock unavailable');
        if (s.jump === 'pending') return new Promise(() => {});
      };
      const handle = (channel, fn) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, fn);
      };
      handle('printer:identify', () => {
        s.discovered++;
        return s.identity ? { serial: 'TEST001', deviceName: '演示打印机', modelId: 'N7' } : null;
      });
      handle('printer:connect', () => {
        s.paired++;
        if (s.throwError) throw new Error('EHOSTUNREACH');
        return {
          connectionState: s.network ? 'error' : 'connected',
          printerNo: 1,
          amsUnits: [],
          error: s.network,
        };
      });
      const phoneStatus = () => {
        s.starts++;
        if (s.phone === 'offline') throw new Error('没有可用的局域网地址，请先连接 Wi-Fi 或有线网络');
        if (s.phone === 'tls') throw new Error('安全连接未就绪，请检查证书或改用电脑识别照片');
        if (s.phone === 'port') throw new Error('EADDRINUSE');
        if (s.phone === 'denied') throw new Error('EPERM');
        return {
          running: true,
          connectedClients: 0,
          ip: s.phone === 'moved' ? '192.168.99.201' : '127.0.0.1',
          availableIps: [{ address: '127.0.0.1', name: 'loopback' }],
          qrDataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2NkYGBgAAAACAABYz9XIAAAAABJRU5ErkJggg==',
          certificateFingerprint: '00:'.repeat(31) + '00',
          tlsEnabled: true,
          url: '',
        };
      };
      handle('companion:start', phoneStatus);
      handle('companion:switchIp', (_e, address) => {
        if (address !== '127.0.0.1') throw new Error('测试地址不匹配');
        s.phone = 'ok';
        return phoneStatus();
      });
    }, networkMessage);
    const scenario = () => app.evaluate(() => globalThis.__scenario);
    await page.getByText(/库存可离线使用/).waitFor();
    await shot('01-offline');
    await button('先看示例').click();
    await button('清掉示例').waitFor();
    assert.ok(
      await page.evaluate(async () => (await window.bambuApi.getState()).spools.some((s) => s.sample)),
    );
    assert.deepEqual(await shellCalls(), []);
    const base = await scenario();
    assert.deepEqual([base.paired, base.discovered, base.starts], [0, 0, 0]);
    assert.equal(
      await page.evaluate(async () => (await window.bambuApi.getCompanionStatus()).running),
      false,
    );
    console.log('✓ 离线示例未启动设备、扫码服务或系统设置');

    // Test the old macOS branch by replacing just the renderer capability flag.
    const capability = async (name) => {
      await app.evaluate(
        ({ ipcMain }, data) => {
          ipcMain.removeHandler('app:getInfo');
          ipcMain.handle('app:getInfo', () => data);
        },
        { ...info, localNetworkApp: name },
      );
      await page.reload();
      await page.locator('aside nav').waitFor();
    };
    if (!info.localNetworkApp) await capability(appName);
    const openPrinter = async () => {
      await button('打印机', page.locator('aside nav')).click();
      await button('连接打印机').click();
      await dialog.waitFor();
    };
    await openPrinter();
    const ip = dialog.getByPlaceholder('192.168.1.120');
    const code = dialog.getByPlaceholder('8 位');
    const serial = dialog.getByPlaceholder('01P00A...');
    const connect = button('连接', dialog);
    const pathText = dialog.getByText('系统设置 → 隐私与安全性 → 本地网络');
    await ip.fill('999.1.1.1');
    await dialog.getByText('未发现设备，可手动填写').waitFor();
    assert.equal(await settings.count(), 0);
    await ip.fill('192.168.99.200');
    await settings.waitFor();
    await shot('02-discovery');
    assert.deepEqual(await shellCalls(), []);
    await settings.focus();
    await settings.press('Enter');
    await pathText.waitFor();
    await dialog.getByText(/未能自动打开/).waitFor();
    assert.ok((await dialog.innerText()).includes('「' + appName + '」'));
    if (env.APP_BIN) assert.match(await dialog.innerText(), /添加「应用程序」里的 BambuMan/);
    assert.equal((await scenario()).paired, 0);
    await mock({ jump: 'ok', identity: true });
    await settings.click();
    await dialog.getByText(/未能自动打开/).waitFor({ state: 'hidden' });
    await pathText.waitFor();
    await button('重新识别打印机').click();
    await dialog.getByText('演示打印机').waitFor();
    assert.equal(await serial.inputValue(), 'TEST001');
    assert.equal(await settings.count(), 0);
    await code.fill('00000000');
    await connect.click();
    await dialog.getByRole('alert').filter({ hasText: '本地网络权限' }).waitFor();
    await mock({ jump: 'reject' });
    await settings.click();
    await dialog.getByText(/未能自动打开/).waitFor();
    assert.equal(await code.inputValue(), '00000000');
    assert.equal((await scenario()).paired, 1);
    await shot('03-pairing');
    for (const network of ['访问码不正确，请重新填写', '证书校验失败，请检查 Bambu Studio']) {
      await mock({ network });
      await connect.click();
      await dialog.getByRole('alert').filter({ hasText: network }).waitFor();
      assert.equal(await settings.count(), 0);
    }
    await mock({ throwError: true });
    await connect.click();
    await settings.waitFor();
    assert.doesNotMatch(await dialog.innerText(), /EHOSTUNREACH|remote method/);
    assert.ok(!(await page.evaluate(async () => (await window.bambuApi.getState()).settings.printer)));
    await mock({ throwError: false, network: null });
    await connect.click();
    await dialog.waitFor({ state: 'hidden' });
    console.log('✓ 首次发现、跳转拒绝和重试、匹配成功、网络与凭据错误区分、表单保留');

    await app.evaluate(
      ({ BrowserWindow }, error) =>
        BrowserWindow.getAllWindows()[0].webContents.send('bambu:event', {
          type: 'printer_status',
          status: { connectionState: 'error', printerNo: 1, error, amsUnits: [] },
        }),
      networkMessage,
    );
    await button('打开「本地网络」设置').waitFor();
    await button('连接打印机').click();
    await settings.waitFor();
    assert.equal(await page.getByRole('button', { name: '打开「本地网络」设置' }).count(), 1);
    await mock({ jump: 'pending' });
    await settings.click();
    await dialog.getByText(/未能自动打开/).waitFor();
    assert.ok(await settings.isEnabled());
    await pathText.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await button('库存', page.locator('aside nav')).click();
    await page.locator('aside button[title="手机扫码"]').click();
    await dialog.getByText(/没有可用的局域网地址/).waitFor();
    assert.equal(await dialog.getByText('用手机相机扫一扫').count(), 0);
    assert.equal(await dialog.getByLabel('局域网地址').count(), 0);
    await shot('04-phone-offline');
    const retry = button('重试', dialog);
    for (const [phone, cause] of [
      ['tls', '证书'],
      ['port', '端口'],
    ]) {
      await mock({ phone });
      await retry.click();
      await dialog.getByRole('alert').filter({ hasText: cause }).waitFor();
      assert.equal(await settings.count(), 0);
      await button('识别电脑里的照片', dialog).waitFor();
    }
    await mock({ phone: 'denied', jump: 'reject' });
    await retry.click();
    await dialog.getByRole('alert').filter({ hasText: '本地网络权限' }).waitFor();
    await settings.click();
    await pathText.waitFor();
    await dialog.getByText(/未能自动打开/).waitFor();
    await shot('05-phone-recovery');
    await mock({ phone: 'ok', jump: 'ok' });
    await retry.click();
    const help = button('连不上？', dialog);
    await help.waitFor();
    assert.equal(await help.getAttribute('aria-expanded'), 'false');
    assert.equal(await settings.count(), 0);
    assert.equal(await dialog.getByLabel('局域网地址').count(), 0);
    await help.click();
    await dialog.getByText(/SHA-256/).waitFor();
    await settings.click();
    await pathText.waitFor();
    await shot('06-phone-help');
    await mock({ phone: 'moved' });
    await button('刷新网络状态', dialog).click();
    await dialog.getByText('原地址不可用').waitFor();
    assert.equal(await dialog.getByAltText('连接二维码').count(), 0);
    assert.equal(await dialog.getByLabel('复制链接').count(), 0);
    assert.equal(await settings.count(), 0);
    await shot('07-phone-address');
    await dialog.getByLabel('局域网地址').selectOption('127.0.0.1');
    await dialog.getByAltText('连接二维码').waitFor();
    assert.equal((await scenario()).phone, 'ok');
    await button('返回扫码设置', dialog).click();
    await help.waitFor();
    assert.equal(await dialog.getByLabel('局域网地址').count(), 0);
    await page.keyboard.press('Escape');
    assert.deepEqual(await shellCalls(), Array(6).fill(settingsUrl));
    console.log('✓ 设备断线、跳转超时、手机未联网、证书和端口错误、权限、地址切换与隐私折叠');

    await capability(undefined);
    await openPrinter();
    await ip.fill('192.168.99.200');
    await dialog.getByText('演示打印机').waitFor();
    await code.fill('00000000');
    await mock({ network: networkMessage });
    await connect.click();
    await dialog.getByRole('alert').filter({ hasText: '同一局域网' }).waitFor();
    assert.equal(await settings.count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('aside button[title="手机扫码"]').click();
    await help.click();
    await dialog.getByText(/检查后重新扫码/).waitFor();
    assert.equal(await settings.count(), 0);
    assert.equal(pageErrors.length, 0, pageErrors.join(' | '));
    console.log('✓ 模拟旧系统时已隐藏本地网络设置入口。ONBOARDING PASS');
  } finally {
    await closeApp(app);
    safeRmDir(dir);
  }
}

main().catch((err) => {
  console.error(sanitize(err.stack || err));
  process.exitCode = 1;
});
