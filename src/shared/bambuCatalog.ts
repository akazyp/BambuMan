import type { Brand, FilamentFinish, FilamentSpec, MaterialType } from './types';
import bambuOfficialData from './bambuOfficialData.json';
import { BRAND_SPECS } from './brandCatalog';

export const BUILTIN_BRANDS: Brand[] = [
  {
    id: 'bambu-lab',
    name: '拓竹 Bambu Lab',
    shortName: '拓竹',
    defaultSpoolTareG: 250,
    isBuiltin: true,
    website: 'https://store.bambulab.com',
  },
  {
    id: 'esun',
    name: '易生 eSUN',
    shortName: '易生',
    defaultSpoolTareG: 230,
    isBuiltin: true,
    website: 'https://www.esunchina.net',
  },
  {
    id: 'polymaker',
    name: '宝利美 Polymaker',
    shortName: 'Polymaker',
    defaultSpoolTareG: 140,
    isBuiltin: true,
    website: 'https://polymaker.com',
  },
  {
    id: 'sunlu',
    name: '三绿 SUNLU',
    shortName: '三绿',
    defaultSpoolTareG: 180,
    isBuiltin: true,
    website: 'https://www.sunlu.com',
  },
  {
    id: 'r3d',
    name: 'R3D',
    shortName: 'R3D',
    defaultSpoolTareG: 127,
    isBuiltin: true,
  },
  {
    id: 'creality',
    name: '创想三维 Creality',
    shortName: '创想三维',
    defaultSpoolTareG: 120,
    isBuiltin: true,
    website: 'https://www.creality.cn',
  },
  { id: 'jayo', name: 'JAYO', shortName: 'JAYO', defaultSpoolTareG: 120, isBuiltin: true },
  {
    id: 'cailab',
    name: '彩多屋 CaiLab',
    shortName: '彩多屋',
    defaultSpoolTareG: 200,
    isBuiltin: true,
    website: 'https://www.cailab3d.com',
  },
  {
    id: 'greatsimple',
    name: '大简 GreatSimple',
    shortName: '大简',
    defaultSpoolTareG: 200,
    isBuiltin: true,
    website: 'https://greatsimple.net',
  },
  {
    id: 'lanbo',
    name: '兰博 Lanbo',
    shortName: '兰博',
    defaultSpoolTareG: 200,
    isBuiltin: true,
    website: 'https://www.rambery3d.com',
  },
];

interface OfficialEntry {
  code: string;
  filaId: string;
  series: string;
  zh: string;
  en: string;
  colors: string[];
  colorType: string;
}

function inferMaterial(series: string): MaterialType {
  if (series.startsWith('Support')) return 'Support';
  if (series.startsWith('PLA')) return 'PLA';
  if (series.startsWith('PETG')) return 'PETG';
  if (series.startsWith('PET-')) return 'PET';
  if (series.startsWith('ABS')) return 'ABS';
  if (series.startsWith('ASA')) return 'ASA';
  if (series.startsWith('TPU')) return 'TPU';
  if (series.startsWith('PC')) return 'PC';
  if (series.startsWith('PA') || series.startsWith('PPA')) return 'PA';
  if (series.startsWith('PPS')) return 'PPS';
  if (series.startsWith('PVA')) return 'PVA';
  return 'Other';
}

function inferFinish(series: string): FilamentFinish {
  if (series.includes('Matte')) return 'matte';
  if (series.includes('Silk')) return 'silk';
  if (series.includes('Metal')) return 'metallic';
  if (series.includes('Sparkle') || series.includes('Galaxy')) return 'sparkle';
  if (series.includes('Translucent')) return 'translucent';
  if (series.includes('Glow')) return 'glow';
  if (series.includes('-CF')) return 'cf';
  if (series.includes('-GF')) return 'gf';
  if (series.includes('Wood')) return 'wood';
  if (series.includes('Marble')) return 'marble';
  return 'glossy';
}

function inferPrintProfile(series: string): {
  tempNozzle: string;
  tempBed: string;
  amsCompatible: boolean;
} {
  if (series.startsWith('PLA Silk')) {
    return { tempNozzle: '210-230℃', tempBed: '35-45℃', amsCompatible: true };
  }
  if (series === 'PLA-CF') {
    return { tempNozzle: '210-240℃', tempBed: '35-45℃', amsCompatible: true };
  }
  if (series === 'PLA Aero') {
    return { tempNozzle: '220-260℃', tempBed: '35-45℃', amsCompatible: true };
  }
  if (series.startsWith('PLA')) {
    return { tempNozzle: '190-230℃', tempBed: '35-45℃', amsCompatible: true };
  }
  if (series === 'PETG Basic' || series === 'PETG Translucent') {
    return { tempNozzle: '240-270℃', tempBed: '65-75℃', amsCompatible: true };
  }
  if (series === 'PETG HF' || series === 'PETG Matte') {
    return { tempNozzle: '230-260℃', tempBed: '65-75℃', amsCompatible: true };
  }
  if (series === 'PETG-CF') {
    return { tempNozzle: '240-270℃', tempBed: '65-75℃', amsCompatible: true };
  }
  if (series === 'ABS' || series === 'ABS-GF') {
    return { tempNozzle: '240-270℃', tempBed: '90-100℃', amsCompatible: true };
  }
  if (series.startsWith('ASA')) {
    return { tempNozzle: '240-270℃', tempBed: '90-100℃', amsCompatible: true };
  }
  if (series.startsWith('PC')) {
    return { tempNozzle: '260-280℃', tempBed: '90-110℃', amsCompatible: true };
  }
  if (series.startsWith('PA') || series.startsWith('PPA') || series === 'PET-CF' || series === 'PPS-CF') {
    return {
      tempNozzle: '270-310℃',
      tempBed: '80-110℃',
      amsCompatible: !series.includes('PPA') && !series.includes('PPS'),
    };
  }
  if (series === 'TPU for AMS') {
    return { tempNozzle: '220-240℃', tempBed: '30-35℃', amsCompatible: true };
  }
  if (series.startsWith('TPU')) {
    return { tempNozzle: '220-240℃', tempBed: '30-35℃', amsCompatible: false };
  }
  if (series === 'PVA') {
    return { tempNozzle: '210-230℃', tempBed: '35-45℃', amsCompatible: true };
  }
  if (series.startsWith('Support')) {
    return { tempNozzle: '190-250℃', tempBed: '35-90℃', amsCompatible: true };
  }
  return { tempNozzle: '200-250℃', tempBed: '45-80℃', amsCompatible: true };
}

export const BAMBU_SPECS: FilamentSpec[] = (bambuOfficialData as OfficialEntry[]).map((entry) => {
  const material = inferMaterial(entry.series);
  const finish = inferFinish(entry.series);
  const profile = inferPrintProfile(entry.series);

  return {
    id: `bambu-${entry.code}`,
    brandId: 'bambu-lab',
    material,
    series: entry.series,
    colorName: entry.zh,
    colorNameEn: entry.en || undefined,
    colorCode: entry.code,
    colorHex: entry.colors[0] || '#888888',
    secondaryHex: entry.colors[1],
    finish,
    barcodes: [],
    netWeightG: 1000,
    spoolTareG: 250,
    tempNozzle: profile.tempNozzle,
    tempBed: profile.tempBed,
    amsCompatible: profile.amsCompatible,
    isBuiltin: true,
    extra: {
      ...(entry.filaId ? { filaId: entry.filaId } : {}),
      ...(entry.colorType ? { colorType: entry.colorType } : {}),
    },
  };
});

export const BUILTIN_SPECS: FilamentSpec[] = [...BAMBU_SPECS, ...BRAND_SPECS];
