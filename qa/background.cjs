'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require('playwright');
const { closeApp } = require('./helpers.cjs');
require('tsx/cjs');
const { InventoryDB } = require('../electron/db.ts');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-handoff-'));
  const executablePath = process.env.APP_BIN || require('electron');
  const args = [...(process.env.APP_BIN ? [] : [process.cwd()]), '--user-data-dir=' + root];
  const state = path.join(root, 'sync-daemon-state.json');
  const read = () => (fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : {});
  const waitFor = async (test) => {
    const end = Date.now() + 18000;
    do {
      const result = test();
      if (result) return result;
      await delay(80);
    } while (Date.now() < end);
    throw new Error('后台交接超时');
  };
  let child, app;
  const start = async () => {
    app = await _electron.launch({ executablePath, args });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.bambuApi);
    const actual = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(fs.realpathSync(actual), fs.realpathSync(root));
    assert.equal(read().pausedByDesktop, true);
    assert.equal(read().pid, child.pid);
    const { claimId } = JSON.parse(fs.readFileSync(path.join(root, 'desktop-active.lock'), 'utf8'));
    assert.equal(read().pausedFor, claimId);
    return page;
  };
  try {
    const db = new InventoryDB(root);
    db.updateSettings({ backgroundSync: { enabled: true, launchAtLogin: false } });
    child = spawn(executablePath, [...args, '--bambuman-sync'], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (v) => process.stderr.write(v));
    await waitFor(() => read().running && !read().pausedByDesktop);
    const one = await start();
    const first = read().pausedFor;
    await one.evaluate(async () => {
      const a = window.bambuApi;
      for (const patch of [{ backgroundSync: { enabled: true } }, { printer: { serial: 'IGNORED' } }]) {
        const failed = await a.updateSettings(patch).then(
          () => false,
          () => true,
        );
        if (!failed) throw Error('绕过了设置保护');
      }
      await a.quickAddBySpecId('bambu-10100');
    });
    await closeApp(app);
    app = undefined;
    await waitFor(() => read().running && !read().pausedByDesktop);
    const two = await start();
    assert.notEqual(read().pausedFor, first);
    assert.equal(await two.evaluate(async () => (await window.bambuApi.getState()).spools.length), 1);
    await two.evaluate(async () => {
      const a = window.bambuApi;
      const loginBlocked = await a.updateBackgroundSync({ launchAtLogin: true }).then(
        () => false,
        () => true,
      );
      if (!loginBlocked || (await a.getState()).settings.backgroundSync.launchAtLogin)
        throw Error('隔离登录项未回滚');
      await a.updateBackgroundSync({ enabled: false });
    });
    await closeApp(app);
    app = undefined;
    await waitFor(() => child.exitCode !== null);
    assert.equal(child.exitCode, 0);
    assert.equal(read().running, false);
    assert.equal(fs.existsSync(path.join(root, 'sync-daemon.pid')), false);
    assert.equal(new InventoryDB(root).getSettings().backgroundSync.enabled, false);
    console.log(
      'HANDOFF PASS: two unique claims, isolation, IPC, rollback, persisted inventory and clean shutdown',
    );
  } finally {
    if (child && child.exitCode === null) child.kill('SIGTERM');
    await closeApp(app);
    if (child && child.exitCode === null && !child.signalCode)
      await waitFor(() => child.exitCode !== null || child.signalCode);
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
