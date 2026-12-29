import type { CatalogProduct } from './types';

/** 同一编号只展示一次。明确的厂商色号在界面上单独展示。 */
export function productLabels(product?: CatalogProduct, colorCode?: string) {
  if (!product) return [];
  const labels: string[] = [];
  if (product.modelCode && product.modelCode !== colorCode) labels.push('型号 ' + product.modelCode);
  if (product.sku && product.sku !== colorCode && product.sku !== product.modelCode)
    labels.push('SKU ' + product.sku);
  return labels;
}
