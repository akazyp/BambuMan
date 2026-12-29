import fs from 'node:fs';
import { readTextRecord } from './fileAccess';
import path from 'node:path';
import sax, { type QualifiedTag } from 'sax';

const modelRelationship = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const modelContentType = 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml';
const invalid = '3MF 主模型或关系文件不完整，请在切片软件中重新导出工程后再试';

function reject(): never {
  throw new Error(invalid);
}

// 只读取包根目录的两个 OPC 清单。不解析外部实体，也不打开 Target 指向的地址。
function readManifest(file: string, root: string, ns: string, visit: (tag: QualifiedTag) => void) {
  const { text } = readTextRecord(file, 2 * 1024 * 1024, invalid);
  const options = { xmlns: true, strictEntities: true };
  const xml = sax.parser(true, options);
  let depth = 0;
  let found = false;
  xml.ondoctype = reject;
  xml.onerror = reject;
  xml.onopentag = (tag) => {
    if (!('local' in tag) || ++depth > 16) reject();
    if (depth === 1) {
      if (found || tag.local !== root || tag.uri !== ns) reject();
      found = true;
    } else if (depth === 2 && tag.uri === ns) visit(tag);
  };
  xml.onclosetag = () => {
    depth--;
  };
  xml.write(text).close();
  if (!found || depth) reject();
}

function key(value: string) {
  return value.normalize('NFC').toLowerCase();
}

function part(value: string) {
  const name = decodeURIComponent(value.replace(/^\/(?!\/)/, ''));
  if (/[\\:?#\p{Cc}]/u.test(name) || name.split('/').some((s) => !s || s === '.' || s === '..')) reject();
  return key(name);
}

// 从已经解包并校验过的相对路径中选取入口；预览允许只读旧工程，导出必须有唯一的主模型。
export function primaryModel(dir: string, parts: string[], required: boolean) {
  try {
    let target: string | undefined;
    readManifest(
      path.join(dir, '_rels', '.rels'),
      'Relationships',
      'http://schemas.openxmlformats.org/package/2006/relationships',
      ({ local, attributes: a }) => {
        if (local !== 'Relationship' || a.Type?.value !== modelRelationship) return;
        if (target || !a.Id?.value || !a.Target?.value || (a.TargetMode && a.TargetMode.value !== 'Internal'))
          reject();
        target = part(a.Target.value);
      },
    );
    const file = parts.find((p) => key(p) === target);
    if (!file || !fs.statSync(path.join(dir, file)).size) reject();
    let fallback: string | undefined;
    let override: string | undefined;
    readManifest(
      path.join(dir, '[Content_Types].xml'),
      'Types',
      'http://schemas.openxmlformats.org/package/2006/content-types',
      ({ local, attributes: a }) => {
        if (local === 'Default' && a.Extension?.value.toLowerCase() === 'model') {
          if (fallback !== undefined) reject();
          fallback = a.ContentType?.value.toLowerCase() ?? '';
        }
        if (local === 'Override' && a.PartName?.value && part(a.PartName.value) === target) {
          if (override !== undefined) reject();
          override = a.ContentType?.value.toLowerCase() ?? '';
        }
      },
    );
    if ((override ?? fallback) !== modelContentType) reject();
    return file;
  } catch {
    if (required) reject();
    return undefined;
  }
}
