import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { x } from 'tar';
import { stripWasmDebug } from '../../../scripts/strip-wasm-debug.mjs';
import { interruptRubyLoops } from '../dist/wasm.js';

const target = new URL('../dist/runtime/', import.meta.url);
const digest = '6c24914c201019e8b39ee132d02dd96ff79e50a515621a6927b44cbcde5d9766';
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const revision = createHash('sha256').update(digest).update(manifest.devDependencies.binaryen).update('O2')
  .update(await readFile(new URL('../dist/wasm.js', import.meta.url))).digest('hex');
let current;
try { current = await readFile(new URL('sha256', target), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (current !== revision) {
  const response = await fetch('https://github.com/ruby/ruby.wasm/releases/download/2.10.1/ruby-4.0-wasm32-unknown-wasip1-full.tar.gz');
  if (!response.ok) throw new Error(`Ruby runtime download failed: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Ruby runtime integrity mismatch');
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  const prefix = 'ruby-4.0-wasm32-unknown-wasip1-full/usr/local/';
  await x({ input: bytes, cwd: fileURLToPath(target), strip: 1,
    filter: path => path.startsWith(prefix + 'lib/') || path === prefix + 'bin/ruby' });
  await rename(new URL('usr/local/bin/ruby', target), new URL('ruby.wasm', target));
  // Keep installed libraries and gem specifications, not download or linker inputs.
  for (const path of ['usr/local/lib/libruby-static.a', 'usr/local/lib/ruby/gems/4.0.0/cache']) {
    await rm(new URL(path, target), { recursive: true, force: true });
  }
  const wasm = new URL('ruby.wasm', target);
  const original = await readFile(wasm);
  const stripped = stripWasmDebug(original);
  // Optimize before publication: Bun's background Wasm compiler otherwise
  // allocates large parallel optimization graphs even for a tiny Ruby script.
  const { default: binaryen } = await import('binaryen');
  const module = binaryen.readBinary(stripped);
  try {
    binaryen.setOptimizeLevel(2);
    binaryen.setShrinkLevel(0);
    module.optimize();
    if (!module.validate()) throw new Error('Invalid optimized Ruby runtime');
    // Loop checkpoints are independent of the per-command memory limit.
    await writeFile(wasm, interruptRubyLoops(module.emitBinary()));
  } finally { module.dispose(); }
  await writeFile(new URL('sha256', target), revision);
}
await writeFile(new URL('usr/local/lib/safe_bash_threads.rb', target),
  await readFile(new URL('../src/threads.rb', import.meta.url)));
