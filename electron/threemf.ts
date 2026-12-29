import { parseSliceInfoWeights } from './sliceWeights';
export { parseSliceInfoWeights } from './sliceWeights';
import { extractModel, writeAndVerifyModel } from './modelArchive';
import { primaryModel } from './modelPackage';
import { validDiameter } from '../src/shared/diameter';
import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hexToRgb, normalizeHex } from '../src/shared/colorUtils';
import type {
  ThreeMfAnalysis,
  ThreeMfColorReplacement,
  ThreeMfColorSlot,
  ThreeMfMeshBucket,
  ThreeMfPreviewData,
} from '../src/shared/types';
import { logError } from './log';

type Point3 = [number, number, number];
// 3MF 4x3 affine matrix in row-vector convention: [m00, m01, m02, m10, m11, m12, m20, m21, m22, m30, m31, m32]
type Mat4x3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const IDENTITY_MAT: Mat4x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const MAX_OUTPUT_TRIS = 250_000;

function parseTransform(attr?: string): Mat4x3 {
  if (!attr) return IDENTITY_MAT;
  const parts = attr.trim().split(/\s+/).map(Number);
  if (parts.length !== 12 || parts.some((n) => !Number.isFinite(n))) {
    return IDENTITY_MAT;
  }
  return parts as Mat4x3;
}

/** Returns matrix applying `child` first, then `parent`: apply(parent, apply(child, p)). */
function multiplyMat(child: Mat4x3, parent: Mat4x3): Mat4x3 {
  return [
    child[0] * parent[0] + child[1] * parent[3] + child[2] * parent[6],
    child[0] * parent[1] + child[1] * parent[4] + child[2] * parent[7],
    child[0] * parent[2] + child[1] * parent[5] + child[2] * parent[8],

    child[3] * parent[0] + child[4] * parent[3] + child[5] * parent[6],
    child[3] * parent[1] + child[4] * parent[4] + child[5] * parent[7],
    child[3] * parent[2] + child[4] * parent[5] + child[5] * parent[8],

    child[6] * parent[0] + child[7] * parent[3] + child[8] * parent[6],
    child[6] * parent[1] + child[7] * parent[4] + child[8] * parent[7],
    child[6] * parent[2] + child[7] * parent[5] + child[8] * parent[8],

    child[9] * parent[0] + child[10] * parent[3] + child[11] * parent[6] + parent[9],
    child[9] * parent[1] + child[10] * parent[4] + child[11] * parent[7] + parent[10],
    child[9] * parent[2] + child[10] * parent[5] + child[11] * parent[8] + parent[11],
  ];
}

function transformPoint(m: Mat4x3, x: number, y: number, z: number): Point3 {
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ];
}

function matDeterminant(m: Mat4x3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

function midPoint(a: Point3, b: Point3): Point3 {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
}

function getAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*"([^"]*)"`, 'i');
  const m = attrs.match(re);
  return m ? m[1] : undefined;
}

function extractMetadataValue(xml: string, key: string): string | undefined {
  const re = /<metadata\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    if (getAttr(m[1], 'key') === key) {
      return getAttr(m[1], 'value');
    }
  }
  return undefined;
}

interface ModelSettingsExtruders {
  objectExtruder: Map<string, number>;
  partExtruder: Map<string, number>;
}

function parseModelSettingsExtruders(tmpDir: string): ModelSettingsExtruders {
  const objectExtruder = new Map<string, number>();
  const partExtruder = new Map<string, number>();
  const settingsPath = path.join(tmpDir, 'Metadata', 'model_settings.config');
  if (!fs.existsSync(settingsPath)) {
    return { objectExtruder, partExtruder };
  }
  const xml = fs.readFileSync(settingsPath, 'utf-8');

  let pos = 0;
  while (pos < xml.length) {
    const objStart = xml.indexOf('<object', pos);
    if (objStart === -1) break;
    const nextChar = xml[objStart + 7];
    if (nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n' && nextChar !== '\r' && nextChar !== '>') {
      pos = objStart + 7;
      continue;
    }
    const openEnd = xml.indexOf('>', objStart);
    if (openEnd === -1) break;
    const objAttrs = xml.slice(objStart + 7, openEnd);
    const objId = getAttr(objAttrs, 'id');
    const objClose = xml.indexOf('</object>', openEnd);
    const objBody = objClose === -1 ? xml.slice(openEnd + 1) : xml.slice(openEnd + 1, objClose);
    pos = objClose === -1 ? xml.length : objClose + 9;
    if (!objId) continue;

    // Parse <part> children first and strip them before reading object-level <metadata>
    let strippedBody = '';
    let pPos = 0;
    while (pPos < objBody.length) {
      const pStart = objBody.indexOf('<part', pPos);
      if (pStart === -1) {
        strippedBody += objBody.slice(pPos);
        break;
      }
      const pNext = objBody[pStart + 5];
      if (pNext !== ' ' && pNext !== '\t' && pNext !== '\n' && pNext !== '\r' && pNext !== '>') {
        strippedBody += objBody.slice(pPos, pStart + 5);
        pPos = pStart + 5;
        continue;
      }
      strippedBody += objBody.slice(pPos, pStart);
      const pOpenEnd = objBody.indexOf('>', pStart);
      if (pOpenEnd === -1) break;
      const pAttrs = objBody.slice(pStart + 5, pOpenEnd);
      const pId = getAttr(pAttrs, 'id');
      const pClose = objBody.indexOf('</part>', pOpenEnd);
      const pBody = pClose === -1 ? objBody.slice(pOpenEnd + 1) : objBody.slice(pOpenEnd + 1, pClose);
      pPos = pClose === -1 ? objBody.length : pClose + 7;

      if (pId) {
        const extRaw = extractMetadataValue(pBody, 'extruder');
        if (extRaw) {
          const ext = parseInt(extRaw, 10);
          if (!Number.isNaN(ext) && ext >= 1) {
            partExtruder.set(`${objId}:${pId}`, ext - 1);
          }
        }
      }
    }

    const objExtRaw = extractMetadataValue(strippedBody, 'extruder');
    if (objExtRaw) {
      const ext = parseInt(objExtRaw, 10);
      if (!Number.isNaN(ext) && ext >= 1) {
        objectExtruder.set(objId, ext - 1);
      }
    }
  }

  return { objectExtruder, partExtruder };
}

interface ParsedTriangle {
  v1: number;
  v2: number;
  v3: number;
  pid?: string;
  p1?: number;
  paintColor?: string;
}

interface ParsedComponent {
  objectId: string;
  path?: string;
  transform: Mat4x3;
}

interface ParsedObject {
  id: string;
  pid?: string;
  pindex?: number;
  vertices?: Float64Array;
  triangles?: ParsedTriangle[];
  components?: ParsedComponent[];
}

interface ParsedBuildItem {
  objectId: string;
  path?: string;
  transform: Mat4x3;
}

interface ParsedModelFile {
  palettes: Map<string, string[]>;
  objects: Map<string, ParsedObject>;
  buildItems: ParsedBuildItem[];
}

function findTagBlocks(xml: string, tagName: string): Array<{ attrs: string; body: string }> {
  const blocks: Array<{ attrs: string; body: string }> = [];
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let pos = 0;

  while (pos < xml.length) {
    const start = xml.indexOf(openToken, pos);
    if (start === -1) break;
    const nextChar = xml[start + openToken.length];
    if (
      nextChar !== ' ' &&
      nextChar !== '\t' &&
      nextChar !== '\n' &&
      nextChar !== '\r' &&
      nextChar !== '>' &&
      nextChar !== '/'
    ) {
      pos = start + openToken.length;
      continue;
    }
    const openEnd = xml.indexOf('>', start);
    if (openEnd === -1) break;
    if (xml[openEnd - 1] === '/') {
      blocks.push({
        attrs: xml.slice(start + openToken.length, openEnd - 1),
        body: '',
      });
      pos = openEnd + 1;
      continue;
    }
    const attrs = xml.slice(start + openToken.length, openEnd);
    const closeIdx = xml.indexOf(closeToken, openEnd + 1);
    if (closeIdx === -1) break;
    blocks.push({
      attrs,
      body: xml.slice(openEnd + 1, closeIdx),
    });
    pos = closeIdx + closeToken.length;
  }
  return blocks;
}

function parseModelFile(filePath: string): ParsedModelFile {
  const xml = fs.readFileSync(filePath, 'utf-8');
  const palettes = new Map<string, string[]>();
  const objects = new Map<string, ParsedObject>();
  const buildItems: ParsedBuildItem[] = [];

  // Resource palettes: <basematerials id="..."> and <(m:)colorgroup id="...">
  for (const block of findTagBlocks(xml, 'basematerials')) {
    const id = getAttr(block.attrs, 'id');
    if (!id) continue;
    const colors: string[] = [];
    const re = /<base\b([^>]*)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block.body)) !== null) {
      const c = getAttr(m[1], 'displaycolor');
      colors.push(c ? toHex6(c) : '#CCCCCC');
    }
    palettes.set(id, colors);
  }

  for (const tag of ['m:colorgroup', 'colorgroup']) {
    for (const block of findTagBlocks(xml, tag)) {
      const id = getAttr(block.attrs, 'id');
      if (!id) continue;
      const colors: string[] = [];
      const re = /<(?:m:)?color\b([^>]*)\/?>/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(block.body)) !== null) {
        const c = getAttr(m[1], 'color');
        colors.push(c ? toHex6(c) : '#CCCCCC');
      }
      palettes.set(id, colors);
    }
  }

  // Objects
  for (const block of findTagBlocks(xml, 'object')) {
    const id = getAttr(block.attrs, 'id');
    if (!id) continue;
    const pid = getAttr(block.attrs, 'pid');
    const pindexRaw = getAttr(block.attrs, 'pindex');
    const pindex = pindexRaw !== undefined ? parseInt(pindexRaw, 10) : undefined;
    const obj: ParsedObject = {
      id,
      pid,
      pindex: pindex !== undefined && !Number.isNaN(pindex) ? pindex : undefined,
    };

    const meshBlocks = findTagBlocks(block.body, 'mesh');
    if (meshBlocks.length > 0) {
      const meshBody = meshBlocks[0].body;
      const vertBlocks = findTagBlocks(meshBody, 'vertices');
      if (vertBlocks.length > 0) {
        const vList: number[] = [];
        const vRe = /<vertex\b([^>]*)\/?>/gi;
        let vm: RegExpExecArray | null;
        while ((vm = vRe.exec(vertBlocks[0].body)) !== null) {
          const x = parseFloat(getAttr(vm[1], 'x') ?? '0');
          const y = parseFloat(getAttr(vm[1], 'y') ?? '0');
          const z = parseFloat(getAttr(vm[1], 'z') ?? '0');
          vList.push(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0);
        }
        obj.vertices = new Float64Array(vList);
      }

      const triBlocks = findTagBlocks(meshBody, 'triangles');
      if (triBlocks.length > 0) {
        const tris: ParsedTriangle[] = [];
        const tRe = /<triangle\b([^>]*)\/?>/gi;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(triBlocks[0].body)) !== null) {
          const attrs = tm[1];
          const v1 = parseInt(getAttr(attrs, 'v1') ?? '-1', 10);
          const v2 = parseInt(getAttr(attrs, 'v2') ?? '-1', 10);
          const v3 = parseInt(getAttr(attrs, 'v3') ?? '-1', 10);
          if (v1 < 0 || v2 < 0 || v3 < 0 || Number.isNaN(v1) || Number.isNaN(v2) || Number.isNaN(v3)) {
            continue;
          }
          const tPid = getAttr(attrs, 'pid');
          const p1Raw = getAttr(attrs, 'p1');
          const p1 = p1Raw !== undefined ? parseInt(p1Raw, 10) : undefined;
          const paintColor = getAttr(attrs, 'paint_color') ?? getAttr(attrs, 'slic3rpe:mmu_segmentation');
          tris.push({
            v1,
            v2,
            v3,
            pid: tPid,
            p1: p1 !== undefined && !Number.isNaN(p1) ? p1 : undefined,
            paintColor: paintColor && paintColor.length > 0 ? paintColor : undefined,
          });
        }
        obj.triangles = tris;
      }
    }

    const compBlocks = findTagBlocks(block.body, 'components');
    if (compBlocks.length > 0) {
      const comps: ParsedComponent[] = [];
      const cRe = /<component\b([^>]*)\/?>/gi;
      let cm: RegExpExecArray | null;
      while ((cm = cRe.exec(compBlocks[0].body)) !== null) {
        const attrs = cm[1];
        const objectId = getAttr(attrs, 'objectid');
        if (!objectId) continue;
        const relPath = getAttr(attrs, 'p:path') ?? getAttr(attrs, 'path');
        comps.push({
          objectId,
          path: relPath,
          transform: parseTransform(getAttr(attrs, 'transform')),
        });
      }
      obj.components = comps;
    }

    objects.set(id, obj);
  }

  // Build items
  for (const buildBlock of findTagBlocks(xml, 'build')) {
    const iRe = /<item\b([^>]*)\/?>/gi;
    let im: RegExpExecArray | null;
    while ((im = iRe.exec(buildBlock.body)) !== null) {
      const attrs = im[1];
      const objectId = getAttr(attrs, 'objectid');
      if (!objectId) continue;
      buildItems.push({
        objectId,
        path: getAttr(attrs, 'p:path') ?? getAttr(attrs, 'path'),
        transform: parseTransform(getAttr(attrs, 'transform')),
      });
    }
  }

  return { palettes, objects, buildItems };
}

function emitPaintedTriangle(
  v0: Point3,
  v1: Point3,
  v2: Point3,
  paintHex: string,
  defaultSlot: number,
  slotCount: number,
  maxDepth: number,
  canSubdivide: () => boolean,
  onDecimated: () => void,
  emitTri: (slotIdx: number, a: Point3, b: Point3, c: Point3) => void,
): void {
  let cursor = paintHex.length - 1;
  const readNibble = (): number => {
    if (cursor < 0) return 0;
    const val = parseInt(paintHex[cursor--], 16);
    return Number.isNaN(val) ? 0 : val;
  };

  const clampSlot = (extruder: number): number => {
    if (extruder <= 0) return defaultSlot;
    const idx = extruder - 1;
    return idx >= 0 && idx < slotCount ? idx : defaultSlot;
  };

  const consumeSubtree = (): number => {
    if (cursor < 0) return 0;
    const nibble = readNibble();
    const splitSides = nibble & 0x3;
    if (splitSides === 0) {
      const state = (nibble >> 2) & 0x3;
      return state === 3 ? readNibble() + 3 : state;
    }
    const childCount = splitSides === 1 ? 2 : splitSides === 2 ? 3 : 4;
    let firstNonZero = 0;
    for (let i = childCount - 1; i >= 0; i--) {
      const sub = consumeSubtree();
      if (firstNonZero === 0 && sub > 0) firstNonZero = sub;
    }
    return firstNonZero;
  };

  const visit = (a0: Point3, a1: Point3, a2: Point3, depth: number): void => {
    if (cursor < 0) {
      emitTri(defaultSlot, a0, a1, a2);
      return;
    }
    const nibble = readNibble();
    const splitSides = nibble & 0x3;
    if (splitSides === 0) {
      const state = (nibble >> 2) & 0x3;
      const extruder = state === 3 ? readNibble() + 3 : state;
      emitTri(clampSlot(extruder), a0, a1, a2);
      return;
    }

    const specialSide = (nibble >> 2) & 0x3;
    const verts: [Point3, Point3, Point3] = [a0, a1, a2];
    const a = verts[specialSide % 3];
    const b = verts[(specialSide + 1) % 3];
    const c = verts[(specialSide + 2) % 3];
    const mAB = midPoint(a, b);
    const mBC = midPoint(b, c);
    const mCA = midPoint(c, a);

    let children: Array<[Point3, Point3, Point3]>;
    if (splitSides === 1) {
      children = [
        [c, a, mAB],
        [c, mAB, b],
      ];
    } else if (splitSides === 2) {
      children = [
        [a, b, mBC],
        [a, mBC, mCA],
        [mCA, mBC, c],
      ];
    } else {
      children = [
        [a, mAB, mCA],
        [mAB, b, mBC],
        [mCA, mBC, c],
        [mAB, mBC, mCA],
      ];
    }

    if (depth >= maxDepth || !canSubdivide()) {
      onDecimated();
      let firstNonZero = 0;
      for (let i = children.length - 1; i >= 0; i--) {
        const sub = consumeSubtree();
        if (firstNonZero === 0 && sub > 0) firstNonZero = sub;
      }
      emitTri(clampSlot(firstNonZero), a0, a1, a2);
      return;
    }

    for (let i = children.length - 1; i >= 0; i--) {
      const [x, y, z] = children[i];
      visit(x, y, z, depth + 1);
    }
  };

  visit(v0, v1, v2, 0);
}

interface MeshInstance {
  modelRelPath: string;
  object: ParsedObject;
  rootObjectId: string;
  compObjectId: string;
  transform: Mat4x3;
}

function modelParts(dir: string) {
  return walkFiles(dir).filter((file) => file.toLowerCase().endsWith('.model'));
}

function declaredRoot(dir: string) {
  const parts = modelParts(dir).map((f) => path.relative(dir, f).split(path.sep).join('/'));
  return primaryModel(dir, parts, true);
}

function buildPreviewData(
  tmpDir: string,
  formatKind: 'bambu_project' | 'standard_3mf',
  slots: ThreeMfColorSlot[],
): ThreeMfPreviewData | undefined {
  if (slots.length === 0) return undefined;

  const allModelFiles = modelParts(tmpDir);
  if (allModelFiles.length === 0) return undefined;

  const tmpRootResolved = path.resolve(tmpDir);
  const fileByLowerRel = new Map<string, string>();
  for (const abs of allModelFiles) {
    const rel = path.relative(tmpRootResolved, abs).split(path.sep).join('/');
    fileByLowerRel.set(rel.toLowerCase(), rel);
  }

  const resolveRelPath = (rawPath: string | undefined, fallbackRel: string): string | undefined => {
    if (!rawPath) return fallbackRel;
    const normalized = path.posix.normalize(rawPath.replace(/\\/g, '/').replace(/^\/+/, ''));
    const abs = path.resolve(tmpRootResolved, normalized);
    if (!abs.startsWith(tmpRootResolved + path.sep)) return undefined;
    if (fileByLowerRel.has(normalized.toLowerCase()) && fs.existsSync(abs)) {
      return path.relative(tmpRootResolved, abs).split(path.sep).join('/');
    }
    return fileByLowerRel.get(normalized.toLowerCase());
  };

  const modelCache = new Map<string, ParsedModelFile>();
  const getModel = (relPath: string): ParsedModelFile | undefined => {
    if (modelCache.has(relPath)) return modelCache.get(relPath);
    const abs = path.resolve(tmpRootResolved, relPath);
    if (!fs.existsSync(abs)) return undefined;
    const parsed = parseModelFile(abs);
    modelCache.set(relPath, parsed);
    return parsed;
  };

  const rootRel =
    primaryModel(tmpDir, Array.from(fileByLowerRel.values()), false) ??
    fileByLowerRel.get('3d/3dmodel.model') ??
    path.relative(tmpRootResolved, allModelFiles[0]).split(path.sep).join('/');
  const rootModel = getModel(rootRel);
  if (!rootModel) return undefined;

  const instances: MeshInstance[] = [];
  const collectObject = (
    relPath: string,
    objectId: string,
    rootObjectId: string,
    parentMat: Mat4x3,
    visited: Set<string>,
  ) => {
    const visitKey = `${relPath}#${objectId}`;
    if (visited.has(visitKey)) return;
    if (visited.size > 64 || instances.length > 100_000) throw new Error('模型组件过多，请简化模型后重试');
    const model = getModel(relPath);
    if (!model) return;
    const obj = model.objects.get(objectId);
    if (!obj) return;

    if (obj.vertices && obj.triangles && obj.triangles.length > 0) {
      instances.push({
        modelRelPath: relPath,
        object: obj,
        rootObjectId,
        compObjectId: objectId,
        transform: parentMat,
      });
    }

    if (obj.components && obj.components.length > 0) {
      visited.add(visitKey);
      for (const comp of obj.components) {
        const nextRel = resolveRelPath(comp.path, relPath);
        if (!nextRel) continue;
        const nextMat = multiplyMat(comp.transform, parentMat);
        collectObject(nextRel, comp.objectId, rootObjectId, nextMat, visited);
      }
      visited.delete(visitKey);
    }
  };

  for (const item of rootModel.buildItems) {
    const targetRel = resolveRelPath(item.path, rootRel);
    if (!targetRel) continue;
    collectObject(targetRel, item.objectId, item.objectId, item.transform, new Set());
  }

  // Fallback for minimal .3mf files lacking <build><item>
  if (instances.length === 0) {
    for (const rel of fileByLowerRel.values()) {
      const m = getModel(rel);
      if (!m) continue;
      for (const obj of m.objects.values()) {
        if (obj.vertices && obj.triangles && obj.triangles.length > 0) {
          instances.push({
            modelRelPath: rel,
            object: obj,
            rootObjectId: obj.id,
            compObjectId: obj.id,
            transform: IDENTITY_MAT,
          });
        }
      }
    }
  }

  if (instances.length === 0) return undefined;

  const totalRawTris = instances.reduce((sum, inst) => sum + (inst.object.triangles?.length ?? 0), 0);
  if (totalRawTris === 0) return undefined;

  const maxPaintDepth = totalRawTris > 180_000 ? 2 : 6;
  const stride = totalRawTris > 300_000 ? Math.ceil(totalRawTris / 250_000) : 1;
  let wasDecimated = stride > 1;

  const hexToSlotIndex = new Map<string, number>();
  for (const slot of slots) {
    hexToSlotIndex.set(slot.colorHex.toUpperCase(), slot.index);
    if (slot.rawColors) {
      for (const raw of slot.rawColors) {
        hexToSlotIndex.set(raw.toUpperCase(), slot.index);
      }
    }
  }

  const extruders =
    formatKind === 'bambu_project'
      ? parseModelSettingsExtruders(tmpDir)
      : { objectExtruder: new Map<string, number>(), partExtruder: new Map<string, number>() };

  const bucketArrays = new Map<number, number[]>();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let triangleCount = 0;

  const emitTri = (slotIdx: number, a: Point3, b: Point3, c: Point3) => {
    let arr = bucketArrays.get(slotIdx);
    if (!arr) {
      arr = [];
      bucketArrays.set(slotIdx, arr);
    }
    arr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (const p of [a, b, c]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
    triangleCount += 1;
  };

  const clampSlotIndex = (idx: number): number => {
    if (idx < 0 || idx >= slots.length) return 0;
    return idx;
  };

  const resolvePaletteSlot = (
    model: ParsedModelFile,
    pid: string | undefined,
    pIdx: number | undefined,
  ): number | undefined => {
    if (!pid || pIdx === undefined) return undefined;
    const palette = model.palettes.get(pid) ?? rootModel.palettes.get(pid);
    if (!palette || pIdx < 0 || pIdx >= palette.length) return undefined;
    return hexToSlotIndex.get(palette[pIdx].toUpperCase());
  };

  let rawCounter = 0;
  for (const inst of instances) {
    const model = getModel(inst.modelRelPath);
    const verts = inst.object.vertices;
    const tris = inst.object.triangles;
    if (!model || !verts || !tris) continue;
    const vertexCount = verts.length / 3;
    const flipWinding = matDeterminant(inst.transform) < 0;

    let defaultSlot: number;
    if (formatKind === 'bambu_project') {
      const candidate =
        extruders.partExtruder.get(`${inst.rootObjectId}:${inst.compObjectId}`) ??
        extruders.objectExtruder.get(inst.rootObjectId) ??
        extruders.objectExtruder.get(inst.compObjectId) ??
        0;
      defaultSlot = clampSlotIndex(candidate);
    } else {
      defaultSlot = resolvePaletteSlot(model, inst.object.pid, inst.object.pindex) ?? 0;
    }

    for (const tri of tris) {
      if (stride > 1 && rawCounter++ % stride !== 0) continue;
      if (tri.v1 >= vertexCount || tri.v2 >= vertexCount || tri.v3 >= vertexCount) continue;

      const p0 = transformPoint(
        inst.transform,
        verts[tri.v1 * 3],
        verts[tri.v1 * 3 + 1],
        verts[tri.v1 * 3 + 2],
      );
      const p1Raw = transformPoint(
        inst.transform,
        verts[tri.v2 * 3],
        verts[tri.v2 * 3 + 1],
        verts[tri.v2 * 3 + 2],
      );
      const p2Raw = transformPoint(
        inst.transform,
        verts[tri.v3 * 3],
        verts[tri.v3 * 3 + 1],
        verts[tri.v3 * 3 + 2],
      );
      const p1 = flipWinding ? p2Raw : p1Raw;
      const p2 = flipWinding ? p1Raw : p2Raw;

      if (formatKind === 'bambu_project' && tri.paintColor) {
        emitPaintedTriangle(
          p0,
          p1,
          p2,
          tri.paintColor,
          defaultSlot,
          slots.length,
          maxPaintDepth,
          () => triangleCount < MAX_OUTPUT_TRIS,
          () => {
            wasDecimated = true;
          },
          emitTri,
        );
      } else {
        const triPid = tri.pid ?? inst.object.pid;
        const triPIdx = tri.p1 ?? inst.object.pindex;
        const mappedSlot =
          formatKind === 'standard_3mf'
            ? (resolvePaletteSlot(model, triPid, triPIdx) ?? defaultSlot)
            : defaultSlot;
        emitTri(mappedSlot, p0, p1, p2);
      }
    }
  }

  if (triangleCount === 0) return undefined;

  const buckets: ThreeMfMeshBucket[] = Array.from(bucketArrays.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([slotIndex, arr]) => ({
      slotIndex,
      positions: new Float32Array(arr),
    }));

  return {
    buckets,
    triangleCount,
    wasDecimated: wasDecimated || undefined,
    boundingBox: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
  };
}

function makeTmpDir(root = os.tmpdir()): string {
  return fs.mkdtempSync(path.join(root, 'bambuman-3mf-'));
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function toHex6(raw: string): string {
  const cleaned = raw.trim().replace(/^#/, '');
  if (cleaned.length >= 6 && /^[0-9a-fA-F]{6}/.test(cleaned)) {
    return `#${cleaned.slice(0, 6).toUpperCase()}`;
  }
  return normalizeHex(raw);
}

function rgbDistSq(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

function rgbToHex(rgb: [number, number, number]): string {
  const c = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`.toUpperCase();
}

function quantizeColors(
  colorsWithCounts: Array<{ hex: string; count: number }>,
  k: number,
): Array<{ centerHex: string; rawColors: string[] }> {
  const pts = colorsWithCounts.map((c) => {
    const rgb = hexToRgb(c.hex);
    return {
      hex: c.hex,
      rgb: [rgb.r, rgb.g, rgb.b] as [number, number, number],
      weight: c.count,
    };
  });

  // Sort by weight descending and pick spread-out initial centers
  const sorted = [...pts].sort((a, b) => b.weight - a.weight);
  const centers: Array<[number, number, number]> = [sorted[0].rgb];
  while (centers.length < k && centers.length < sorted.length) {
    let bestPt = sorted[0];
    let bestScore = -1;
    for (const p of sorted) {
      let minDist = Infinity;
      for (const c of centers) {
        const d = rgbDistSq(p.rgb, c);
        if (d < minDist) minDist = d;
      }
      const score = minDist * Math.sqrt(p.weight);
      if (score > bestScore) {
        bestScore = score;
        bestPt = p;
      }
    }
    centers.push([...bestPt.rgb]);
  }

  const assignments = new Array<number>(pts.length).fill(0);
  for (let iter = 0; iter < 10; iter++) {
    for (let i = 0; i < pts.length; i++) {
      let bestIdx = 0;
      let bestD = Infinity;
      for (let j = 0; j < centers.length; j++) {
        const d = rgbDistSq(pts[i].rgb, centers[j]);
        if (d < bestD) {
          bestD = d;
          bestIdx = j;
        }
      }
      assignments[i] = bestIdx;
    }

    const sums = centers.map(() => ({ r: 0, g: 0, b: 0, w: 0 }));
    for (let i = 0; i < pts.length; i++) {
      const s = sums[assignments[i]];
      s.r += pts[i].rgb[0] * pts[i].weight;
      s.g += pts[i].rgb[1] * pts[i].weight;
      s.b += pts[i].rgb[2] * pts[i].weight;
      s.w += pts[i].weight;
    }
    for (let j = 0; j < centers.length; j++) {
      if (sums[j].w > 0) {
        centers[j] = [sums[j].r / sums[j].w, sums[j].g / sums[j].w, sums[j].b / sums[j].w];
      }
    }
  }

  const buckets = centers.map((c, idx) => ({
    centerHex: rgbToHex(c),
    rawColors: [] as string[],
    weight: 0,
    idx,
  }));
  for (let i = 0; i < pts.length; i++) {
    buckets[assignments[i]].rawColors.push(pts[i].hex);
    buckets[assignments[i]].weight += pts[i].weight;
  }

  return buckets
    .filter((b) => b.rawColors.length > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(({ centerHex, rawColors }) => ({ centerHex, rawColors }));
}

export async function parseThreeMfFile(filePath: string, root?: string): Promise<ThreeMfAnalysis> {
  const tmpDir = makeTmpDir(root);
  try {
    await extractModel(filePath, tmpDir);
    return analyzeModel(tmpDir, path.basename(filePath), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function analyzeModel(tmpDir: string, fileName: string, includePreview: boolean): ThreeMfAnalysis {
  const sourceId = crypto.randomUUID();
  // Path A: Bambu Studio / OrcaSlicer project_settings.config
  const projConfigPath = path.join(tmpDir, 'Metadata', 'project_settings.config');
  if (fs.existsSync(projConfigPath)) {
    let proj: {
      filament_colour?: string[];
      filament_type?: string[];
      filament_diameter?: Array<number | string>;
      filament_settings_id?: string[];
    };
    try {
      proj = JSON.parse(fs.readFileSync(projConfigPath, 'utf-8')) as {
        filament_colour?: string[];
        filament_type?: string[];
        filament_diameter?: Array<number | string>;
        filament_settings_id?: string[];
      };
    } catch (err) {
      logError('threemf:open-config', err);
      throw new Error('模型里的配色信息已损坏，请用切片软件重新保存模型后再打开', { cause: err });
    }
    const colours = Array.isArray(proj.filament_colour) ? proj.filament_colour : [];
    const types = Array.isArray(proj.filament_type) ? proj.filament_type : [];

    let usedWeights = new Map<number, number>();
    const sliceInfoPath = path.join(tmpDir, 'Metadata', 'slice_info.config');
    if (fs.existsSync(sliceInfoPath)) {
      usedWeights = parseSliceInfoWeights(fs.readFileSync(sliceInfoPath, 'utf-8'), 'all');
    }

    if (colours.length > 0) {
      if (
        colours.length > 256 ||
        !colours.every((v) => typeof v === 'string' && /^#?[a-f0-9]{6}([a-f0-9]{2})?$/i.test(v))
      ) {
        throw new Error('模型中的颜色槽位无效，请在切片软件中核对颜色');
      }
      const diameters = Array.isArray(proj.filament_diameter) ? proj.filament_diameter : [];
      const presets = Array.isArray(proj.filament_settings_id) ? proj.filament_settings_id : [];
      if (diameters.some((d) => !validDiameter(Number(d))))
        throw new Error('模型中的线径无效，请在切片软件中核对');

      const slots: ThreeMfColorSlot[] = colours.map((rawHex, idx) => ({
        id: `proj-${idx}`,
        index: idx,
        label: `耗材槽 ${idx + 1}`,
        colorHex: toHex6(rawHex),
        diameterMm: diameters.length
          ? Number(diameters[idx] ?? (diameters.length === 1 ? diameters[0] : 1.75))
          : 1.75,
        preset: typeof presets[idx] === 'string' ? presets[idx].trim().slice(0, 160) : undefined,
        material: types[idx] ? String(types[idx]).trim() : undefined,
        usedG: usedWeights.has(idx + 1) ? Number(usedWeights.get(idx + 1)!.toFixed(1)) : undefined,
        source: 'project_settings',
      }));

      const preview = includePreview ? buildPreviewData(tmpDir, 'bambu_project', slots) : undefined;
      return {
        sourceId,
        fileName,
        formatKind: 'bambu_project',
        slots,
        totalColorsFound: slots.length,
        preview,
      };
    }
  }

  // Path B: Standard 3MF (AI generators, Blender, Fusion, etc.)
  const modelFiles = modelParts(tmpDir);
  const colorCounts = new Map<
    string,
    { count: number; name?: string; source: 'basematerials' | 'colorgroup' }
  >();

  for (const mf of modelFiles) {
    const xml = fs.readFileSync(mf, 'utf-8');

    // <base name="Body" displaycolor="#C89B6EFF" />
    for (const m of xml.matchAll(/<base\b([^>]*)\/?>/gi)) {
      const attrs = m[1];
      const colorM = attrs.match(/\bdisplaycolor="(#[0-9a-fA-F]{6,8})"/i);
      if (!colorM) continue;
      const hex = toHex6(colorM[1]);
      const nameM = attrs.match(/\bname="([^"]+)"/i);
      const existing = colorCounts.get(hex);
      colorCounts.set(hex, {
        count: (existing?.count ?? 0) + 1,
        name: existing?.name ?? nameM?.[1],
        source: 'basematerials',
      });
    }

    // <m:color color="#E63946FF" /> or <color color="#E63946FF" />
    for (const m of xml.matchAll(/<(?:m:)?color\b[^>]*\bcolor="(#[0-9a-fA-F]{6,8})"/gi)) {
      const hex = toHex6(m[1]);
      const existing = colorCounts.get(hex);
      colorCounts.set(hex, {
        count: (existing?.count ?? 0) + 1,
        name: existing?.name,
        source: existing?.source ?? 'colorgroup',
      });
    }
  }

  if (colorCounts.size > 100_000) throw new Error('模型的颜色数量过多，请先在切片软件中减少颜色');
  if (colorCounts.size === 0) {
    throw new Error(
      '这个模型里没有颜色信息，可能是纯单色白模，请先在切片软件里涂色并保存，或改用「从图片取色」',
    );
  }

  if (colorCounts.size > 16) {
    const clustered = quantizeColors(
      Array.from(colorCounts.entries()).map(([hex, meta]) => ({ hex, count: meta.count })),
      6,
    );
    const slots: ThreeMfColorSlot[] = clustered.map((cl, idx) => ({
      id: `cluster-${idx}`,
      index: idx,
      label: `色系 ${idx + 1}（归并 ${cl.rawColors.length} 色）`,
      colorHex: cl.centerHex,
      source: 'colorgroup',
      rawColors: cl.rawColors,
    }));
    const preview = includePreview ? buildPreviewData(tmpDir, 'standard_3mf', slots) : undefined;
    return {
      sourceId,
      fileName,
      formatKind: 'standard_3mf',
      slots,
      totalColorsFound: colorCounts.size,
      wasQuantized: true,
      preview,
    };
  }

  const slots: ThreeMfColorSlot[] = Array.from(colorCounts.entries()).map(([hex, meta], idx) => ({
    id: `std-${idx}`,
    index: idx,
    label: meta.name || `模型颜色 ${idx + 1}`,
    colorHex: hex,
    source: meta.source,
    rawColors: [hex],
  }));

  const preview = includePreview ? buildPreviewData(tmpDir, 'standard_3mf', slots) : undefined;
  return {
    sourceId,
    fileName,
    formatKind: 'standard_3mf',
    slots,
    totalColorsFound: slots.length,
    preview,
  };
}

const changedSource = '模型内容或槽位已变化，请重新打开原文件再导出';
const verifyError = '导出副本未通过回读校验，原文件未修改';
type Change = { slot: ThreeMfColorSlot; hex: string };

/** 以重新读取的源文件确定槽位和分组，忽略界面生成的颜色名称及分组提示。 */
function changesFor(analysis: ThreeMfAnalysis, input: ThreeMfColorReplacement[]) {
  if (!Array.isArray(input) || !input.length || input.length > analysis.slots.length)
    throw new Error(changedSource);
  const changes = new Map<number, Change>();
  for (const change of input) {
    const slot = analysis.slots.find((s) => s.id === change?.slotId);
    if (
      !slot ||
      changes.has(slot.index) ||
      (change.slotIndex !== undefined && change.slotIndex !== slot.index) ||
      !/^#[a-f0-9]{6}$/i.test(change.newHex) ||
      slot.colorHex.toUpperCase() !== change.originalHex?.toUpperCase()
    ) {
      throw new Error(changedSource);
    }
    changes.set(slot.index, { slot, hex: change.newHex.toUpperCase() });
  }
  return changes;
}

function replaceRgb(previous: string, hex: string) {
  return hex + (previous.match(/^#?[\da-f]{6}([\da-f]{2})$/i)?.[1] ?? '');
}

function recolorProject(dir: string, changes: Map<number, Change>) {
  const config = path.join(dir, 'Metadata', 'project_settings.config');
  const proj = JSON.parse(fs.readFileSync(config, 'utf8'));
  for (const [index, change] of changes) {
    proj.filament_colour[index] = replaceRgb(proj.filament_colour[index], change.hex);
  }
  fs.writeFileSync(config, JSON.stringify(proj, null, 4), 'utf8');
  const slice = path.join(dir, 'Metadata', 'slice_info.config');
  if (fs.existsSync(slice)) {
    const xml = fs.readFileSync(slice, 'utf8').replace(/<filament\b[^>]*>/gi, (tag: string) => {
      const id = tag.match(/\sid\s*=\s*["'](\d+)["']/i);
      const change = id && changes.get(Number(id[1]) - 1);
      if (!change) return tag;
      return tag.replace(
        /(\scolor\s*=\s*["'])(#?[\da-f]{6}(?:[\da-f]{2})?)(["'])/i,
        (_, pre, hex, post) => pre + replaceRgb(hex, change.hex) + post,
      );
    });
    fs.writeFileSync(slice, xml, 'utf8');
  }
  return proj;
}

function recolorStandard(dir: string, changes: Map<number, Change>) {
  const remap = new Map<string, string>();
  for (const { slot, hex } of changes.values()) {
    for (const raw of slot.rawColors ?? [slot.colorHex]) remap.set(raw.toUpperCase(), hex);
  }
  for (const file of modelParts(dir)) {
    const xml = fs.readFileSync(file, 'utf8');
    const next = xml.replace(/<(?:base|(?:m:)?color)\b[^>]*>/gi, (tag: string) =>
      tag.replace(
        /(\s(?:displaycolor|color)\s*=\s*["'])(#[\da-f]{6})([\da-f]{0,2}["'])/gi,
        (_match, pre, hex, post) => pre + (remap.get(hex.toUpperCase()) ?? hex) + post,
      ),
    );
    if (next !== xml) fs.writeFileSync(file, next, 'utf8');
  }
  return remap;
}

export function destinationStamp(source: string, destination: string) {
  if (path.extname(destination).toLowerCase() !== '.3mf') throw new Error('请将副本保存为 .3mf 文件');
  if (!fs.existsSync(destination)) return '';
  const dest = fs.lstatSync(destination);
  const src = fs.statSync(source);
  if (!dest.isFile() || (dest.dev === src.dev && dest.ino === src.ino))
    throw new Error('请另存为副本，不能覆盖原模型');
  return [dest.dev, dest.ino, dest.mtimeMs, dest.size].join('/');
}

export async function exportRemappedThreeMf(
  sourcePath: string,
  outputPath: string,
  replacements: ThreeMfColorReplacement[],
  root?: string,
): Promise<void> {
  const stamp = destinationStamp(sourcePath, outputPath);
  const tmpDir = makeTmpDir(root);
  const stage = path.join(path.dirname(outputPath), '.bambuman-' + crypto.randomUUID() + '.3mf');
  try {
    await extractModel(sourcePath, tmpDir, true);
    const primary = declaredRoot(tmpDir);
    const original = analyzeModel(tmpDir, path.basename(sourcePath), false);
    const changes = changesFor(original, replacements);
    const project = original.formatKind === 'bambu_project';
    const expectedConfig = project ? recolorProject(tmpDir, changes) : undefined;
    const remap = project ? undefined : recolorStandard(tmpDir, changes);
    await writeAndVerifyModel(tmpDir, walkFiles(tmpDir), stage);
    const verifyDir = makeTmpDir(root);
    try {
      await extractModel(stage, verifyDir);
      if (declaredRoot(verifyDir) !== primary) throw new Error(verifyError);
      const readback = analyzeModel(verifyDir, path.basename(stage), false);
      if (readback.formatKind !== original.formatKind) throw new Error(verifyError);
      if (project) {
        const config = JSON.parse(
          fs.readFileSync(path.join(verifyDir, 'Metadata', 'project_settings.config'), 'utf8'),
        );
        if (!isDeepStrictEqual(config, expectedConfig) || original.slots.length !== readback.slots.length)
          throw new Error(verifyError);
        for (const { index, colorHex, material, preset, diameterMm } of original.slots) {
          const slot = readback.slots[index];
          if (
            slot.colorHex !== (changes.get(index)?.hex ?? colorHex) ||
            slot.material !== material ||
            slot.preset !== preset ||
            slot.diameterMm !== diameterMm
          )
            throw new Error(verifyError);
        }
      } else {
        const colors = (m: ThreeMfAnalysis) => m.slots.flatMap((s) => s.rawColors ?? [s.colorHex]);
        const expected = new Set(colors(original).map((c) => remap?.get(c) ?? c));
        if (!isDeepStrictEqual(new Set(colors(readback)), expected)) throw new Error(verifyError);
      }
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }
    if (stamp !== destinationStamp(sourcePath, outputPath))
      throw new Error('目标文件刚刚被修改，请选择新的文件名');
    fs.renameSync(stage, outputPath);
  } finally {
    fs.rmSync(stage, { force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
