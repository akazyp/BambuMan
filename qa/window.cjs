'use strict';
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyRuntimeIsolation, installMainProcessMocks, closeApp, safeRmDir } = require('./helpers.cjs');

async function isolatedWindow(run, seed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-qa-'));
  const out = process.env.QA_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-shots-'));
  fs.mkdirSync(out, { recursive: true });
  const env = { ...process.env, BAMBUMAN_QA_LOOPBACK: '1' };
  delete env.VITE_DEV_SERVER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    if (seed) {
      require('tsx/cjs');
      const { InventoryDB } = require('../electron/db.ts');
      seed(new InventoryDB(root));
    }
    app = await _electron.launch({
      executablePath: process.env.APP_BIN || require('electron'),
      env,
      args: [...(process.env.APP_BIN ? [] : [process.cwd()]), '--user-data-dir=' + root, '--mute-audio'],
    });
    const p = await app.firstWindow();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.setDefaultTimeout(7000);
    await p.locator('aside nav').waitFor();
    await verifyRuntimeIsolation(app, p, root);
    await installMainProcessMocks(app);
    const nav = (name) => p.locator('aside nav').getByRole('button', { name, exact: true }).click();
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: typeof name === 'string' });
    const resize = async (w, h) => {
      const wref = await app.browserWindow(p);
      await wref.evaluate((win, [w, h]) => win.setContentSize(w, h), [w, h]);
      await p.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    };
    const state = () => p.evaluate(() => window.bambuApi.getState());
    const shot = async (name) => {
      await p.mouse.move(18, 26);
      await p.evaluate(() =>
        Promise.allSettled(
          document
            .getAnimations()
            .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
            .map((a) => a.finished),
        ),
      );
      await p.screenshot({ path: path.join(out, name + '.png') });
      const outside = await p.evaluate(() =>
        [...document.querySelectorAll('main header button,[role=dialog] footer button,aside nav button')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width && (r.right > innerWidth + 1 || r.left < 0 || r.bottom > innerHeight + 1);
          })
          .map((el) => el.innerText),
      );
      assert.deepEqual(outside, []);
    };
    await run({ root, out, app, p, nav, btn, resize, state, shot });
    assert.deepEqual(errors, []);
  } catch (error) {
    const p = app?.windows()[0];
    if (p) await p.screenshot({ path: path.join(out, 'error.png') }).catch(() => {});
    throw error;
  } finally {
    await closeApp(app);
    safeRmDir(root);
  }
}
module.exports = { isolatedWindow };
