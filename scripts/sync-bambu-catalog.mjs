import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const LOCAL_SOURCE =
  '/Applications/BambuStudio.app/Contents/Resources/profiles/BBL/filament/filaments_color_codes.json';
const REMOTE_SOURCE =
  'https://raw.githubusercontent.com/bambulab/BambuStudio/9d78c04efd9d0bb9354c1b7ee547a291c5d9f50e/resources/profiles/BBL/filament/filaments_color_codes.json';
const OUTPUT_PATH = path.join(root, 'src/shared/bambuOfficialData.json');

function toHex6(raw) {
  if (typeof raw !== 'string') return '#888888';
  const cleaned = raw.trim().replace(/^#/, '');
  if (cleaned.length >= 6 && /^[0-9a-fA-F]{6}/.test(cleaned)) {
    return `#${cleaned.slice(0, 6).toUpperCase()}`;
  }
  if (cleaned.length === 3 && /^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  return '#888888';
}

async function loadRawCatalog() {
  if (process.argv.includes('--local')) {
    console.log(`[sync-bambu] Reading local Bambu Studio catalog: ${LOCAL_SOURCE}`);
    return JSON.parse(fs.readFileSync(LOCAL_SOURCE, 'utf-8'));
  }
  console.log(`[sync-bambu] Fetching pinned catalog from GitHub...`);
  const res = await fetch(REMOTE_SOURCE);
  if (!res.ok) {
    throw new Error(`Failed to fetch catalog: HTTP ${res.status}`);
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (
    createHash('sha256').update(data).digest('hex') !==
    'b051786e40ecd3202c192465112c41fe23364b19d5ff2eeffcca4a2a02beef88'
  )
    throw new Error('Unexpected upstream catalog checksum');
  return JSON.parse(data.toString('utf8'));
}

async function main() {
  const raw = await loadRawCatalog();
  if (!raw || !Array.isArray(raw.data)) {
    throw new Error('Unexpected JSON structure: missing data[] array');
  }

  const entries = raw.data
    .map((item) => {
      const code = String(item.fila_color_code ?? '').trim();
      const filaId = String(item.fila_id ?? '').trim();
      const series = String(item.fila_type ?? '').trim();
      const zh = String(item.fila_color_name?.zh ?? item.fila_color_name?.en ?? '').trim();
      const en = String(item.fila_color_name?.en ?? '').trim();
      const colors = Array.isArray(item.fila_color) ? item.fila_color.map(toHex6).filter(Boolean) : [];
      const colorType = String(item.fila_color_type ?? '').trim();

      if (!code || !series || !zh || colors.length === 0) {
        return null;
      }

      return {
        code,
        filaId,
        series,
        zh,
        en,
        colors,
        colorType,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.code.localeCompare(b.code));

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  const output = JSON.stringify(entries, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (output !== fs.readFileSync(OUTPUT_PATH, 'utf8'))
      throw new Error('Bundled catalog differs from the selected source.');
    console.log('Catalog verified:', entries.length);
    return;
  }
  fs.writeFileSync(OUTPUT_PATH, output, 'utf8');
  console.log(`[sync-bambu] Wrote ${entries.length} official Bambu Lab filaments to ${OUTPUT_PATH}`);
}

main().catch((err) => {
  console.error('[sync-bambu] Failed:', err);
  process.exit(1);
});
