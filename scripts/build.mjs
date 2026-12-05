
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

async function main() {
  console.log('Building HomeGuard production application...');

  // Only generated output is removed. The original src directory
  // and all existing application files remain untouched.
  await fs.rm(DIST, { recursive: true, force: true });
  await fs.mkdir(DIST, { recursive: true });

  await build({
    absWorkingDir: ROOT,
    entryPoints: ['src/index.js'],
    outfile: 'dist/homeguard-agent.js',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    metafile: false,
    logLevel: 'info'
  });

  // The TP-Link adapter uses createRequire(import.meta.url).
  // Keep it beside the bundled ESM entry point.
  await fs.copyFile(
    path.join(ROOT, 'src/router/tplink/tp_link_router.cjs'),
    path.join(DIST, 'tp_link_router.cjs')
  );

  // Retain the simulator data for optional virtual-router testing.
  const simulatorDir = path.join(DIST, 'simulator');
  await fs.mkdir(simulatorDir, { recursive: true });

  await fs.copyFile(
    path.join(ROOT, 'src/simulator/virtual-router-state.json'),
    path.join(simulatorDir, 'virtual-router-state.json')
  );

  console.log('');
  console.log('Production build completed.');
  console.log('Output: dist/');
  console.log('  homeguard-agent.js');
  console.log('  tp_link_router.cjs');
  console.log('  simulator/virtual-router-state.json');
}

main().catch(error => {
  console.error('Production build failed:', error);
  process.exitCode = 1;
});
