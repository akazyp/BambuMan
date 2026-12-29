import { diameterOf } from '../src/shared/diameter';
import { codeKey } from '../src/shared/colorCodes';
import type {
  DatabaseSchema,
  FilamentSpec,
  MobileCatalogBrand,
  MobileCatalogColor,
  MobileCatalogPayload,
  MobileCatalogSeries,
} from '../src/shared/types';

/** Public catalog data only. Never return device credentials, notes or raw label text. */
export function mobileCatalog(
  state: Pick<DatabaseSchema, 'labelMemory' | 'spools' | 'specs' | 'brands'>,
): MobileCatalogPayload {
  const learnedCodes = new Map<string, Set<string>>();
  for (const m of state.labelMemory ?? []) {
    if (typeof m.raw?.colorCode !== 'string') continue;
    const codes = learnedCodes.get(m.specId) ?? new Set<string>();
    codes.add(codeKey(m.raw.colorCode));
    learnedCodes.set(m.specId, codes);
  }
  const counts = new Map<string, number>();
  for (const spool of state.spools) {
    if (!spool.sample && spool.status !== 'empty')
      counts.set(spool.specId, (counts.get(spool.specId) ?? 0) + 1);
  }
  const specsByBrand = new Map<string, FilamentSpec[]>();
  for (const spec of state.specs) {
    let list = specsByBrand.get(spec.brandId);
    if (!list) {
      list = [];
      specsByBrand.set(spec.brandId, list);
    }
    list.push(spec);
  }

  const brands: MobileCatalogBrand[] = state.brands.map((brand) => {
    const brandSpecs = specsByBrand.get(brand.id) ?? [];
    const seriesMap = new Map<string, MobileCatalogSeries>();
    for (const spec of brandSpecs) {
      const key = `${spec.material}\0${spec.series}`;
      let entry = seriesMap.get(key);
      if (!entry) {
        entry = {
          name: spec.series,
          material: spec.material,
          colors: [],
        };
        seriesMap.set(key, entry);
      }
      const hints = learnedCodes.get(spec.id);
      const color: MobileCatalogColor = {
        product: spec.product,
        tempNozzle: spec.tempNozzle,
        tempBed: spec.tempBed,
        colorRef: spec.extra?.colorRef === true || undefined,
        amsCompatible: spec.amsCompatible,
        diameterMm: diameterOf(spec),
        labelCode: !spec.colorCode && hints?.size === 1 ? [...hints][0] : undefined,
        colorCode: spec.colorCode,
        stock: counts.get(spec.id) || 0,
        ...(spec.barcodes.length ? { barcodes: spec.barcodes } : {}),
        id: spec.id,
        colorName: spec.colorName,
        colorHex: spec.colorHex,
        ...(spec.colorNameEn ? { colorNameEn: spec.colorNameEn } : {}),
        ...(spec.secondaryHex ? { secondaryHex: spec.secondaryHex } : {}),
        ...(spec.finish ? { finish: spec.finish } : {}),
        ...(spec.netWeightG ? { netWeightG: spec.netWeightG } : {}),
      };
      entry.colors.push(color);
    }
    return {
      id: brand.id,
      name: brand.name,
      shortName: brand.shortName,
      series: Array.from(seriesMap.values()),
    };
  });

  return { brands };
}
