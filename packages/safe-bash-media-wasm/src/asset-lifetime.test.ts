import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';

for (const platform of ['node', 'browser']) test(`${platform} releases source bytes after compilation while retaining the module`, async () => {
  const url = new URL(`../dist/platform.${platform}.js`, import.meta.url).href;
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { setImmediate } from 'node:timers/promises';
    fs.readFile = async () => 'trusted glue';
    syncBuiltinESMExports();
    globalThis.fetch = async () => new Response('trusted glue');
    const { loadMediaAssets } = await import(${JSON.stringify(url)});
    let reference;
    const runtime = await loadMediaAssets(new URL('https://assets.invalid/'), 'tool', () => {
      const bytes = new Uint8Array(16 * 1024 * 1024);
      bytes.set([0, 97, 115, 109, 1, 0, 0, 0]);
      reference = new WeakRef(bytes.buffer);
      return bytes.subarray(0, 8);
    });
    await setImmediate();
    globalThis.gc();
    assert.ok(reference.deref(), 'uncompiled input must remain available');
    const compilation = runtime.module;
    const module = await compilation;
    for (let attempt = 0; attempt < 20; attempt++) {
      await setImmediate();
      globalThis.gc();
      if (!reference.deref()) break;
    }
    assert.equal(reference.deref() === undefined, true, 'compiled runtime must release its original source buffer');
    assert.equal(runtime.module, compilation);
    assert.equal(await runtime.module, module);
    assert.ok(new WebAssembly.Instance(module));
    console.log('released');
  `]);
  assert.equal(stdout.trim(), 'released');
});
