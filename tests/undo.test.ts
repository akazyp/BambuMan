import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture';

test('换色后称重、批量入库后单独编辑，任何旧撤销都不得部分写盘', (t) => {
  const { data } = fixture(t);
  const db = data();
  const [a, b] = db.getState().specs;
  const add = db.withUndo(() => db.quickAddBySpecId(a.id, { count: 3 }));
  const ids = add.spools.map((s) => s.id);
  const recolor = db.withUndo(() => db.reassignSpoolsSpec(ids, b.id));
  db.updateSpool(ids[1], { remainingG: 510, status: 'opened' });
  assert.throws(() => db.undo(recolor.undoId!), /已变更/);
  assert.throws(() => db.undo(add.state.undoId!), /已变更/);
  assert.ok(
    data()
      .getSpools()
      .every((s) => s.specId === b.id),
  );
  assert.equal(data().getSpool(ids[1])?.remainingG, 510);
  assert.equal(data().getSpools().length, 3);
});

test('删除撤销保留原卷号、RFID 和改名后的位置，一次性撤销可回退整批', (t) => {
  const { data } = fixture(t);
  const db = data();
  const [spec] = db.getState().specs;
  const added = db.withUndo(() => db.quickAddBySpecId(spec.id, { count: 3 }));
  db.undo(added.state.undoId!);
  assert.equal(data().getSpools().length, 0);
  assert.throws(() => db.undo(added.state.undoId!), /过期/);
  const [sp] = db.quickAddBySpecId(spec.id, { location: '1号防潮箱' }).spools;
  db.updateSpool(sp.id, { trayUuid: 'EXAMPLE123', notes: '私有备注' });
  const deleted = db.withUndo(() => db.deleteSpool(sp.id));
  db.renameLocation('1号防潮箱', '工作间');
  db.undo(deleted.undoId!);
  assert.deepEqual(
    [data().getSpool(sp.id)?.location, data().getSpool(sp.id)?.trayUuid],
    ['工作间', 'EXAMPLE123'],
  );
});

test('批量移动全部校验后提交，恢复旧备份后撤销记录失效', (t) => {
  const { data } = fixture(t);
  const db = data();
  const [spec] = db.getState().specs;
  const added = db.withUndo(() => db.quickAddBySpecId(spec.id, { count: 4 }));
  const refs = added.spools.map(({ id, updatedAt }) => ({ id, updatedAt }));
  db.updateSpool(refs[0].id, { notes: '已更新' });
  assert.throws(() => db.moveToStorage(refs, '耗材货架'), /已变更/);
  assert.ok(
    data()
      .getSpools()
      .every((s) => s.location === '未分配'),
  );
  const moved = db.withUndo(() => db.moveToStorage(db.getSpools(), '耗材货架'));
  assert.ok(
    data()
      .getSpools()
      .every((s) => s.location === '耗材货架'),
  );
  assert.ok(db.importJson(db.exportJson(), 'replace').ok);
  assert.throws(() => db.undo(moved.undoId!), /过期/);
});
