import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ScanSession } from '../electron/scanSession';
import { fixture } from './fixture';

const partial = ['三绿 SUNLU', '颜色：黑色'];
function camera(t: TestContext) {
  const db = fixture(t).data();
  db.updateSettings({ autoAddKnownLabels: true });
  let time = 100;
  let latency = 0;
  let rows: string[] = [];
  const session = new ScanSession(
    db,
    () => {},
    () => 'local-test',
    '',
    false,
    {
      now: () => time,
      read: async () => {
        time += latency;
        return {
          fullText: rows.join('\n'),
          lines: rows.map((text, i) => ({
            text,
            confidence: 0.99,
            x: 0.1,
            y: 0.05 + i * 0.15,
            w: 0.55,
            h: 0.09,
          })),
        };
      },
    },
  );
  const scan = (
    texts = partial,
    wait = 450,
    duration = 100,
    clientId = 'a',
    source: 'mobile' | 'desktop' = 'mobile',
  ) => {
    time += wait;
    rows = texts;
    latency = duration;
    return session.processOcrImageFile('frame', { mode: 'add', live: true, clientId, source });
  };
  t.after(() => {
    assert.equal(db.getState().spools.length, 0);
    assert.equal(db.getState().labelMemory?.length ?? 0, 0);
  });
  return { scan, session };
}

test('慢速实时识别连续三次未拍到系列时仍能进入确认，旧净重不能传给新画面', async (t) => {
  const { scan } = camera(t);
  const first = await scan([...partial, '净重：750g'], 450, 3200);
  assert.equal(first.status, 'reading');
  assert.equal(first.draft?.netWeightG, 750);
  const next = await scan(partial, 450, 3200);
  assert.equal(next.status, 'reading');
  assert.equal(next.draft?.netWeightG, 1000);
  const third = await scan(partial, 450, 5000);
  assert.equal(third.status, 'third_party_draft');
  assert.ok(third.draft?.missing.includes('series'));
  assert.equal(third.draft?.netWeightG, 1000);
  assert.equal(third.draft?.colorName, '黑色');
  assert.equal((await scan()).status, 'reading');
});

test('快帧可以互补，闲置后重新计数，过期字段不得补全或触发记忆', async (t) => {
  const { scan } = camera(t);
  const start = [...partial, '净重：750g'];
  assert.equal((await scan(start)).status, 'reading');
  const next = await scan();
  assert.equal(next.status, 'reading');
  assert.equal(next.draft?.netWeightG, 750);
  const delayed = await scan(partial, 4001);
  assert.equal(delayed.status, 'reading');
  assert.equal(delayed.draft?.netWeightG, 1000);
  assert.equal((await scan()).status, 'reading');
  assert.equal((await scan()).status, 'third_party_draft');
});

test('实时扫描分开手机、桌面和会话，换色或重置后重新计数', async (t) => {
  const { scan, session } = camera(t);
  const white = ['三绿 SUNLU', '颜色：白色'];
  assert.equal((await scan()).status, 'reading');
  assert.equal((await scan()).status, 'reading');
  assert.equal((await scan(partial, 50, 50, 'b')).status, 'reading');
  assert.equal((await scan(partial, 50, 50, 'a', 'desktop')).status, 'reading');
  assert.equal((await scan(white)).status, 'reading');
  assert.equal((await scan(white)).status, 'reading');
  session.clearFrames();
  assert.equal((await scan(white)).status, 'reading');
  assert.equal((await scan(white)).status, 'reading');
  const result = await scan(white);
  assert.equal(result.status, 'third_party_draft');
  assert.equal(result.draft?.colorName, '白色');
});
