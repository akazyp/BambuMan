import { identifiers, matchesQuery } from '@shared/catalogQuery';
import { diameterOf } from '@shared/diameter';
import { colorNames, commonColorName } from '@shared/colorAliases';
import { codeKey } from '@shared/colorCodes';
import type {
  LabelDraft,
  MobileCatalogPayload,
  MobileCatalogBrand,
  MobileCatalogSeries,
  MobileCatalogColor,
} from '@shared/types';

export type CatalogRow = {
  brand: MobileCatalogBrand;
  series: MobileCatalogSeries;
  color: MobileCatalogColor;
};

export function searchCatalog(
  catalog: MobileCatalogPayload | null,
  query: string,
  brandId: string,
  seriesKey: string,
) {
  const text = codeKey(query);
  const results: Array<CatalogRow & { rank: number; barcode: boolean }> = [];
  for (const brand of catalog?.brands ?? []) {
    if (brandId && brandId !== brand.id) continue;
    for (const series of brand.series) {
      if (seriesKey && seriesKey !== series.material + ':' + series.name) continue;
      const base = codeKey([brand.name, brand.shortName, series.material, series.name].join(' '));
      for (const color of series.colors) {
        const barcode =
          !!text && (!!color.barcodes?.includes(query.trim()) || color.product?.barcode === text);
        const ids = identifiers(color);
        const names = colorNames(color.colorName, color.colorNameEn).map(codeKey);
        // 数字按完整标识匹配，不能把 40 当作 040 或把 1000 当作 10001。
        const rank =
          text && (ids.includes(text) || barcode)
            ? 0
            : text && names.includes(text)
              ? 1
              : text && ids.some((id) => id.startsWith(text))
                ? 2
                : 3;
        if (rank > 0 && !matchesQuery([base, ...ids, ...names, diameterOf(color) + 'mm'].join(' '), text))
          continue;
        results.push({ brand, series, color, rank, barcode });
      }
    }
  }
  return results.sort((a, b) => a.rank - b.rank || (b.color.stock ?? 0) - (a.color.stock ?? 0));
}

export function manualDraft(
  brand?: MobileCatalogBrand,
  series?: MobileCatalogSeries,
  color?: MobileCatalogColor,
  query = '',
): LabelDraft {
  const q = query.trim();
  const codeLike =
    !commonColorName(q) &&
    /^(?:[A-Za-z0-9][A-Za-z0-9._/-]*|RAL \d{4})$/i.test(q) &&
    (/\d/.test(q) || /^[A-Z]{2,8}$/.test(q)) &&
    !/^(?:PLA|PETG|ABS|TPU|ASA|PC|PET|PA|PPS|PVA|PVB|COPE)$/i.test(q);
  return {
    diameterMm: diameterOf(color),
    brandId: brand?.id,
    detectedBrandName: brand?.shortName,
    specId: color?.id,
    material: series?.material ?? 'Other',
    series: series?.name ?? '',
    colorName:
      color?.colorName ?? (commonColorName(q) || (!codeLike && !/\s/.test(q) && q.length <= 40 ? q : '')),
    colorNameEn: color?.colorNameEn,
    tempNozzle: color?.tempNozzle,
    tempBed: color?.tempBed,
    colorCode: color ? color.colorCode || color.labelCode : codeLike && q.length <= 40 ? q : undefined,
    colorHex: color?.colorHex ?? '#8E9299',
    finish: color?.finish ?? 'glossy',
    netWeightG: color?.netWeightG ?? 1000,
    amsCompatible: color?.amsCompatible ?? series?.material !== 'TPU',
    missing: [
      ...(!brand ? ['brand' as const] : []),
      ...(!series ? ['series' as const] : []),
      ...(!color && (codeLike || !q) ? ['color' as const] : []),
    ],
  };
}
