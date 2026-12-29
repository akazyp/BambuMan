import type { Brand, FilamentSpec, OcrLine, SpoolFormat } from '../src/shared/types';
import { analyzeBambuLabel, type BambuLabelAnalysis, type BambuMatchResult } from './bambuLabel';

export { analyzeBambuLabel, type BambuLabelAnalysis, type BambuMatchResult };

export function detectFormat(fullText: string): SpoolFormat | undefined {
  if (/refill|补充装|无料盘|无盘|无卷盘/i.test(fullText)) return 'refill';
  if (/with\s*spool|带料盘|带盘|含料盘/i.test(fullText)) return 'spool';
  return undefined;
}

/**
 * 识别拓竹官方标签，认得准才返回，因为返回后会直接入库。
 * 第三方标签常写“适用拓竹”，批次号也可能恰好是五位数，这两种都不能算。
 */
export function matchBambuLabel(
  fullText: string,
  brands: Brand[],
  specs: FilamentSpec[],
  lines?: OcrLine[],
): BambuMatchResult | undefined {
  const analysis = analyzeBambuLabel(fullText, brands, specs, lines);
  return analysis.kind === 'match' ? analysis.match : undefined;
}
