import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = __dirname;
const extensionDir = resolve(root, 'extension');
const vendorDir = resolve(extensionDir, 'vendor', 'onnxruntime');
const ortDist = resolve(root, 'node_modules', 'onnxruntime-web', 'dist');

mkdirSync(vendorDir, { recursive: true });
cpSync(ortDist, vendorDir, { recursive: true });

await build({
  entryPoints: [resolve(root, 'src', 'content.js')],
  bundle: true,
  outfile: resolve(extensionDir, 'content.js'),
  format: 'iife',
  platform: 'browser',
  target: ['chrome120'],
  sourcemap: false,
  minify: false,
  loader: {
    '.json': 'json'
  },
  define: {
    'process.env.NODE_ENV': '"production"',
    'global': 'globalThis'
  }
});

console.log('Built extension/content.js and copied ONNX Runtime assets.');
