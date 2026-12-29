import fs from 'node:fs';
import path from 'node:path';

// 让 UI、集成与回归样本共用同一包结构，真实切片软件的预设不随测试发布。
export function addModelManifests(dir: string, target = '/3D/3dmodel.model') {
  const rels = path.join(dir, '_rels', '.rels');
  const types = path.join(dir, '[Content_Types].xml');
  fs.mkdirSync(path.dirname(rels), { recursive: true });
  fs.writeFileSync(
    rels,
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="main" Target="' +
      target +
      '" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
  );
  fs.writeFileSync(
    types,
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
  );
  return [rels, types];
}
