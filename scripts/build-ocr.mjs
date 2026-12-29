import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcPath = path.join(root, 'native/ocr.swift');
const outDir = path.join(root, 'dist-electron');
const outPath = path.join(outDir, 'bambu-ocr');
const CODESIGN_BIN = '/usr/bin/codesign';
const CODESIGN_IDENTIFIER = 'com.bambuman.app.ocr';

function verifySignature(targetPath, { quiet = false } = {}) {
  execFileSync(CODESIGN_BIN, ['--verify', '--strict', '--all-architectures', targetPath], {
    stdio: quiet ? 'ignore' : 'inherit',
  });
}

function signAndVerify(targetPath) {
  execFileSync(
    CODESIGN_BIN,
    ['--force', '--sign', '-', '--identifier', CODESIGN_IDENTIFIER, '--timestamp=none', targetPath],
    { stdio: 'inherit' },
  );
  verifySignature(targetPath);
}

if (process.platform !== 'darwin') {
  console.log('[build-ocr] Skipping native Apple Vision OCR compile (not macOS).');
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });

if (fs.existsSync(outPath)) {
  const srcStat = fs.statSync(srcPath);
  const universal =
    execFileSync('lipo', ['-archs', outPath], { encoding: 'utf-8' }).trim().split(' ').length === 2;
  const outStat = fs.statSync(outPath);
  if (
    universal &&
    outStat.mtimeMs >= Math.max(srcStat.mtimeMs, fs.statSync(fileURLToPath(import.meta.url)).mtimeMs)
  ) {
    try {
      verifySignature(outPath, { quiet: true });
      console.log('[build-ocr] bambu-ocr is up to date.');
      process.exit(0);
    } catch {
      console.log('[build-ocr] Cached bambu-ocr failed signature verification, re-signing...');
      signAndVerify(outPath);
      console.log('[build-ocr] Re-signed cached bambu-ocr.');
      process.exit(0);
    }
  }
}

console.log('[build-ocr] Compiling native Apple Vision OCR helper...');
// 同时支持 Apple 芯片和 Intel，最低 macOS 13，与 Electron 外壳保持一致
const slices = ['arm64', 'x86_64'].map((arch) => {
  const slice = `${outPath}-${arch}`;
  execFileSync(
    'swiftc',
    [
      '-O',
      '-target',
      `${arch}-apple-macos13.0`,
      '-framework',
      'Vision',
      '-framework',
      'Foundation',
      srcPath,
      '-o',
      slice,
    ],
    { stdio: 'inherit' },
  );
  return slice;
});
execFileSync('lipo', ['-create', ...slices, '-output', outPath], { stdio: 'inherit' });
for (const slice of slices) fs.unlinkSync(slice);
signAndVerify(outPath);
console.log(`[build-ocr] Built ${outPath}`);
