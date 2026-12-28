import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import { x } from 'tar';
import { stripWasmDebug } from '../../../scripts/strip-wasm-debug.mjs';
import { interruptRubyLoops } from '../dist/wasm.js';

const target = new URL('../dist/runtime/', import.meta.url);
const digest = '6c24914c201019e8b39ee132d02dd96ff79e50a515621a6927b44cbcde5d9766';
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const revision = createHash('sha256').update(digest).update(manifest.devDependencies.binaryen).update('O2')
  .update(await readFile(new URL(import.meta.url)))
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
  // PStore 0.2.0 caches its platform check in a Proc bound to the mutable
  // store, which Ractor.make_shareable rejects. Keep the check itself and
  // leave the existing atomic rename, locking and cleanup strategy intact.
  const pstore = new URL('usr/local/lib/ruby/gems/4.0.0/gems/pstore-0.2.0/lib/pstore.rb', target);
  const source = await readFile(pstore, 'utf8');
  const platformCheck = / {2}def on_windows\?\n[\s\S]*?\n {2}end\n/;
  if (!platformCheck.test(source)) throw new Error('Unexpected bundled PStore platform check');
  await writeFile(pstore, source.replace(platformCheck, `  def on_windows?
    RUBY_PLATFORM =~ /mswin|mingw|bccwin|wince/
  end
`));
  const wasm = new URL('ruby.wasm', target);
  const original = await readFile(wasm);
  const stripped = stripWasmDebug(original);
  // Optimize before publication: Bun's background Wasm compiler otherwise
  // allocates large parallel optimization graphs even for a tiny Ruby script.
  const { default: binaryen } = await import('binaryen');
  const module = binaryen.readBinary(stripped);
  try {
    // wasi-libc's flock is an EINVAL stub. Keep Ruby's flushing, retries and
    // exceptions, replacing only that stub with our errno-returning host call.
    const flock = binaryen.getFunctionInfo(module.getFunction('flock'));
    const body = binaryen.getExpressionInfo(flock.body);
    const store = binaryen.getExpressionInfo(body.children?.[0]);
    if (body.id !== binaryen.BlockId || store.id !== binaryen.StoreId || store.bytes !== 4
      || binaryen.getExpressionInfo(store.value).value !== 28) throw new Error('Unexpected Ruby flock stub');
    module.addFunctionImport('safe_bash_flock', 'wasi_snapshot_preview1', 'safe_bash_flock', flock.params, binaryen.i32);
    module.removeFunction('flock');
    module.addFunction('flock', flock.params, binaryen.i32, [binaryen.i32], module.block(null, [
      module.local.set(2, module.call('safe_bash_flock', [module.local.get(0, binaryen.i32), module.local.get(1, binaryen.i32)], binaryen.i32)),
      module.if(module.local.get(2, binaryen.i32), module.block(null, [
        module.i32.store(store.offset, store.align, store.ptr, module.local.get(2, binaryen.i32)),
        module.i32.const(-1),
      ]), module.i32.const(0)),
    ]));
    binaryen.setOptimizeLevel(2);
    binaryen.setShrinkLevel(0);
    module.optimize();
    if (!module.validate()) throw new Error('Invalid optimized Ruby runtime');
    // Loop checkpoints are independent of the per-command memory limit.
    await writeFile(new URL('ruby.wasm.br', target), brotliCompressSync(interruptRubyLoops(module.emitBinary()), { params: {
      [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24,
    } }));
    await rm(wasm);
  } finally { module.dispose(); }
  await writeFile(new URL('sha256', target), revision);
}
await writeFile(new URL('usr/local/lib/safe_bash_threads.rb', target),
  await readFile(new URL('../src/threads.rb', import.meta.url)));
