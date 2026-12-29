import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

async function build() {
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(root, 'electron/modelWorker.ts')],
      outfile: path.join(root, 'dist-electron/model-worker.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node24',
      sourcemap: true,
    }),
    esbuild.build({
      entryPoints: [path.join(root, 'electron/main.ts')],
      outfile: path.join(root, 'dist-electron/main.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      sourcemap: true,
      external: ['electron', 'ws', 'qrcode'],
      alias: {
        '@shared': path.join(root, 'src/shared'),
      },
    }),
    esbuild.build({
      entryPoints: [path.join(root, 'electron/preload.ts')],
      outfile: path.join(root, 'dist-electron/preload.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      sourcemap: true,
      external: ['electron'],
      alias: {
        '@shared': path.join(root, 'src/shared'),
      },
    }),
    esbuild.build({
      entryPoints: [path.join(root, 'electron/syncStandalone.ts')],
      outfile: path.join(root, 'dist-electron/bambu-sync.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      sourcemap: true,
      alias: {
        '@shared': path.join(root, 'src/shared'),
      },
    }),
  ]);
  console.log('[build-electron] Built main.cjs, preload.cjs, model-worker.cjs and bambu-sync.cjs');
}

build().catch((err) => {
  console.error('[build-electron] Failed:', err);
  process.exit(1);
});
