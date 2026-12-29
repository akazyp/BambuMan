import type { FilamentSpec } from './types';
import rows from './openFilaments.json';

// 离线目录由 scripts/generate-open-catalog.ts 生成。用户绑定的包装条码单独存储。
export const BRAND_SPECS: FilamentSpec[] = (rows as Array<Omit<FilamentSpec, 'barcodes' | 'isBuiltin'>>).map(
  (row) => ({ ...row, barcodes: [], isBuiltin: true }),
);
