import type { FilamentSpec, SpoolItem } from './types';

/** 品牌管理中的预检和写入前的复核共用，避免更改品牌时丢失个人资料。 */
export function brandDeleteProblem(specs: FilamentSpec[], spools: SpoolItem[]) {
  const ids = new Set(specs.map((s) => s.id));
  const count = spools.filter((sp) => ids.has(sp.specId)).length;
  if (count) return `还有 ${count} 卷耗材记录（含已用完），不能删除品牌。`;
  if (specs.some((s) => !s.isBuiltin)) return '还有自建色卡，请先移到其他品牌或删除色卡。';
  if (specs.some((s) => s.barcodes.length)) return '还有已绑定的包装条码，请先解绑。';
  return '';
}
