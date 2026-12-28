import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { stripWasmDebug } from '../../../scripts/strip-wasm-debug.mjs';

const root = new URL('../', import.meta.url);
const vendor = new URL('src/vendor/', root), output = new URL('dist/vendor/', root);
mkdirSync(output, { recursive: true });
const wasm = stripWasmDebug(readFileSync(new URL('python.wasm', vendor)));
writeFileSync(new URL('python.wasm.br', output), brotliCompressSync(wasm, { params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24
} }));
rmSync(new URL('python.wasm', output), { force: true });
for (const name of readdirSync(vendor)) {
  if (name.startsWith('LICENSE.')) copyFileSync(new URL(name, vendor), new URL(name, output));
}
