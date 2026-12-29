import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { InventoryDB } from '../electron/db';
import type { PrinterConfig } from '../src/shared/types';

export function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambuman-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    data: (name = 'inventory') => new InventoryDB(path.join(dir, name)),
    file: (name = 'inventory') => path.join(dir, name, 'user-data.json'),
  };
}

export function printer(serial: string, address: number): PrinterConfig {
  return {
    serial,
    ip: '192.0.2.' + address,
    accessCode: 'fixture-only',
    autoConnect: false,
    autoSyncToInventory: false,
    autoCreateMissing: false,
    autoDeductThirdPartyOnFinish: false,
  };
}
