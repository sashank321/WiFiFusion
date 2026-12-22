import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

const reactBitsLicense = await readFile(new URL('./src/react-bits/LICENSE.md', import.meta.url), 'utf8');

await build({
  absWorkingDir: fileURLToPath(new URL('./', import.meta.url)),
  entryPoints: ['src/dashboard.jsx'],
  outfile: 'dashboard.js',
  bundle: true,
  format: 'esm',
  minify: true,
  jsx: 'automatic',
  legalComments: 'inline',
  banner: { js: `/*! React Bits components\n${reactBitsLicense.replaceAll('*/', '* /')}\n*/` },
  target: ['chrome110', 'edge110', 'firefox115'],
  define: { 'process.env.NODE_ENV': '"production"' }
});
