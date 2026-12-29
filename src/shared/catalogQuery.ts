import { codeKey } from './colorCodes';
import type { CatalogProduct } from './types';

interface Identifiable {
  colorCode?: string;
  labelCode?: string;
  product?: CatalogProduct;
  barcodes?: string[];
}

export function identifiers(item: Identifiable) {
  return [
    item.colorCode,
    item.labelCode,
    item.product?.modelCode,
    item.product?.sku,
    item.product?.barcode,
    ...(item.barcodes ?? []),
  ]
    .map(codeKey)
    .filter(Boolean);
}

export function exactIdentifier(item: Identifiable, query: string) {
  const key = codeKey(query);
  return !!key && identifiers(item).includes(key);
}

/** 色号、型号和条码是一段文本，前导零有意义。关键词仍可组合，例如“三绿 PLA 040”。 */
export function matchesQuery(haystack: string, query: string) {
  const all = codeKey(haystack);
  const words = all.split(' ');
  return codeKey(query)
    .split(' ')
    .every((part) => {
      if (/^\d+$/.test(part)) return words.includes(part);
      if (/^\d+\.\d+(?:MM)?$/.test(part))
        return words.includes(part.replace(/MM$/, '') + 'MM') || words.includes(part);
      return all.includes(part);
    });
}

export function uniqueIdentifier<T extends Identifiable>(items: T[], query: string) {
  const hits = items.filter((item) => exactIdentifier(item, query));
  return hits.length === 1 ? hits[0] : undefined;
}
