import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { addModelManifests } from '../scripts/modelFixture';
import { fixture } from './fixture';
import {
  aggregateDemand,
  candidateFor,
  colorChanges,
  demandSummary,
  paletteInventory,
} from '../src/shared/palettePlan';
import { parseThreeMfFile, exportRemappedThreeMf } from '../electron/threemf';
import { extractModel, writeAndVerifyModel } from '../electron/modelArchive';

async function mixed(t: TestContext) {
  const { data, dir } = fixture(t);
  const db = data();
  const original = {
    filament_colour: ['#000000FF', '#080808', '#101010'],
    filament_type: ['PLA', 'PETG', 'PLA'],
    filament_diameter: ['1.75', '1.75', '1.75'],
    nozzle_temperature: ['220', '260', '220'],
    filament_settings_id: ['PLA Basic', 'PETG HF', 'PLA Basic'],
  };
  const root = path.join(dir, 'model');
  fs.mkdirSync(path.join(root, 'Metadata'), { recursive: true });
  const config = path.join(root, 'Metadata', 'project_settings.config');
  const usage = path.join(root, 'Metadata', 'slice_info.config');
  fs.writeFileSync(config, JSON.stringify(original));
  fs.writeFileSync(
    usage,
    '<config><plate><filament id="1" type="PLA" color="#000000FF" used_g="60"/><filament id="2" type="PETG" color="#080808" used_g="20"/><filament id="3" type="PLA" color="#101010" used_g="60"/></plate></config>',
  );
  const file = path.join(dir, 'mixed.3mf');
  const manifests = addModelManifests(root);
  const model = path.join(root, '3D', '3dmodel.model');
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(
    model,
    '<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources/><build/></model>',
  );
  await writeAndVerifyModel(root, [config, usage, model, ...manifests], file);
  const source = await parseThreeMfFile(file);
  return { db, file, dir, source, original, out: path.join(dir, 'pastel.3mf') };
}

test('各槽独立匹配材质和直径，同款合计 120 克时 100 克库存缺 20 克', async (t) => {
  const { db, source } = await mixed(t);
  const pla = db.getSpecById('bambu-10200')!;
  const petg = db.getState().specs.find((s) => s.material === 'PETG' && !s.diameterMm)!;
  assert.ok(petg);
  assert.ok(candidateFor(source.slots[0], pla, 'same'));
  assert.ok(!candidateFor(source.slots[1], pla, 'same'));
  assert.ok(candidateFor(source.slots[1], petg, 'same'));
  assert.ok(!candidateFor(source.slots[0], { ...pla, diameterMm: 2.85 }, 'all'));
  db.addSpool({ specId: pla.id, remainingG: 100, status: 'opened' });
  const assignments = source.slots.map((s) => ({ ...s, targetSpecId: s.index === 1 ? petg.id : pla.id }));
  const [a, b] = aggregateDemand(assignments, paletteInventory(db.getSpools()));
  assert.equal(a.shortG, 20);
  assert.equal(b.shortG, 20);
  assert.match(demandSummary(a), /120 g.*100 g.*缺 20 g/);
  const [incomplete] = aggregateDemand(
    [...assignments, { ...assignments[0], usedG: undefined }],
    paletteInventory(db.getSpools()),
  );
  assert.match(demandSummary(incomplete), /未知.*至少缺 20 g/);
});

test('删槽后添加参考色不会参与导出，显式跨材质试色不改原类型、预设、温度和透明度', async (t) => {
  const { db, file, dir, source, out, original } = await mixed(t);
  const specs = new Map(db.getState().specs.map((s) => [s.id, s]));
  const red = db.getSpecById('bambu-10200')!;
  const slots = [
    ...source.slots.slice(1).map((s) => ({ ...s, targetSpecId: red.id })),
    { id: 'manual', label: '参考色', colorHex: '#123456', targetSpecId: red.id },
  ];
  const changes = colorChanges(source, slots, specs);
  assert.deepEqual(
    changes.map((c) => c.slotIndex),
    [1, 2],
  );
  assert.throws(() => colorChanges(source, [...slots, slots[0]], specs), /重复/);
  fs.writeFileSync(out, 'previous');
  await assert.rejects(exportRemappedThreeMf(file, out, [changes[0], changes[0]]), /槽位/);
  assert.equal(fs.readFileSync(out, 'utf8'), 'previous');
  await assert.rejects(exportRemappedThreeMf(file, file, changes), /副本/);
  await exportRemappedThreeMf(
    file,
    out,
    changes.map((c) => ({ ...c, newMaterial: 'PLA' })),
  );
  const dir2 = path.join(dir, 'copied');
  await extractModel(out, dir2);
  const read = (name: string) => fs.readFileSync(path.join(dir2, 'Metadata', name + '.config'), 'utf8');
  assert.deepEqual(JSON.parse(read('project_settings')), {
    ...original,
    filament_colour: ['#000000FF', red.colorHex, red.colorHex],
  });
  assert.match(read('slice_info'), /id="2" type="PETG"/);
  assert.deepEqual(
    (await parseThreeMfFile(file)).slots.map((s) => s.material),
    ['PLA', 'PETG', 'PLA'],
  );
});

test('关系文件缺失、指向错误、外链、重复入口或声明错误时仍能查色，导出不改已有副本', async (t) => {
  const { file, dir, out, source } = await mixed(t);
  const root = path.join(dir, 'unpacked');
  await extractModel(file, root);
  const config = path.join(root, 'Metadata', 'project_settings.config');
  const model = path.join(root, '3D', '3dmodel.model');
  const [rels, types] = addModelManifests(root);
  const rel = fs.readFileSync(rels, 'utf8');
  const type = fs.readFileSync(types, 'utf8');
  const slot = source.slots[0];
  const changes = [{ slotId: slot.id, originalHex: slot.colorHex, newHex: '#FF0000' }];
  fs.writeFileSync(out, 'keep');
  for (const [index, [relation, content]] of [
    ['', type],
    [rel, ''],
    [rel.replace('3dmodel.model', 'missing.model'), type],
    [rel.replace('Target=', 'TargetMode="External" Target='), type],
    [rel.replace('/3D/', '/%2e%2e/3D/'), type],
    [rel.replace('</Relationships>', rel.slice(rel.indexOf('<Relationship '))), type],
    [
      rel,
      type.replace('</Types>', '<Override PartName="/3D/3dmodel.model" ContentType="text/plain"/></Types>'),
    ],
    ['<!DOCTYPE Relationships>' + rel, type],
    [rel.slice(0, -5), type],
  ].entries()) {
    const broken = path.join(dir, 'incomplete-' + index + '.3mf');
    fs.writeFileSync(rels, relation);
    fs.writeFileSync(types, content);
    await writeAndVerifyModel(
      root,
      [config, model, ...(relation ? [rels] : []), ...(content ? [types] : [])],
      broken,
    );
    assert.equal((await parseThreeMfFile(broken)).slots.length, 3);
    await assert.rejects(exportRemappedThreeMf(broken, out, changes), /3MF 主模型/);
    assert.equal(fs.readFileSync(out, 'utf8'), 'keep');
  }
});

test('主模型按关系选择，支持非默认目录、前缀、编码与单独内容类型声明', async (t) => {
  const { file, dir, out, source } = await mixed(t);
  const root = path.join(dir, 'alternate');
  await extractModel(file, root);
  const [rels, types] = addModelManifests(root, 'Models/main%20part.model');
  fs.writeFileSync(
    rels,
    fs
      .readFileSync(rels, 'utf8')
      .replace('<Relationships xmlns=', '<r:Relationships xmlns:r=')
      .replace('<Relationship ', '<r:Relationship ')
      .replace('</Relationships>', '</r:Relationships>')
      .replaceAll('"', "'"),
  );
  fs.writeFileSync(
    types,
    fs
      .readFileSync(types, 'utf8')
      .replace('Default Extension="model"', 'Override PartName="/Models/main%20part.model"'),
  );
  const alt = path.join(root, 'Models', 'main part.model');
  fs.mkdirSync(path.dirname(alt));
  fs.writeFileSync(
    alt,
    '<model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="4" y="0" z="0"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>',
  );
  const proj = path.join(dir, 'alternate.3mf');
  await writeAndVerifyModel(
    root,
    [
      rels,
      types,
      alt,
      path.join(root, '3D', '3dmodel.model'),
      path.join(root, 'Metadata', 'project_settings.config'),
    ],
    proj,
  );
  const slot = source.slots[0];
  await exportRemappedThreeMf(proj, out, [
    { slotId: slot.id, originalHex: slot.colorHex, newHex: '#FF0000' },
  ]);
  const readback = await parseThreeMfFile(out);
  assert.equal(readback.slots[0].colorHex, '#FF0000');
  assert.deepEqual(readback.preview?.boundingBox.max, [4, 3, 0]);
});
