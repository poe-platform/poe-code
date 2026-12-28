import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import * as browser from '../dist/platform.browser.js';
import * as node from '../dist/platform.node.js';

for (const [name, platform] of [['node', node], ['browser', browser]] as const) {
  test(`${name} allows a byte loader to reconstruct an asset from shared input`, async t => {
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const requests: string[] = [];
    const controller = new AbortController();
    if (name === 'node') {
      t.mock.method(fs, 'readFile', async (url: URL, options: { signal?: AbortSignal }) => {
        assert.equal(options.signal, controller.signal);
        requests.push(url.pathname);
        return url.pathname.endsWith('.cjs') ? 'trusted glue' : wasm;
      });
      syncBuiltinESMExports();
      t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    } else t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
      assert.equal(options.signal, controller.signal);
      requests.push(url.pathname);
      return new Response(url.pathname.endsWith('.cjs') ? 'trusted glue' : wasm);
    });
    const runtime = await platform.loadMediaAssets(new URL('https://assets.invalid/'), 'tool',
      (url, signal) => platform.readMediaBytes(new URL('shared.wasm', url), signal), controller.signal);
    assert.deepEqual(requests.sort(), ['/shared.wasm', '/tool.cjs']);
    assert.ok(await runtime.module instanceof WebAssembly.Module);
  });

  test(`${name} byte reads preserve the caller's cancellation reason`, async t => {
    const controller = new AbortController(), reason = new Error('retired asset load');
    if (name === 'node') {
      t.mock.method(fs, 'readFile', async () => { controller.abort(reason); throw new Error('host cancellation'); });
      syncBuiltinESMExports();
      t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    } else t.mock.method(globalThis, 'fetch', async () => { controller.abort(reason); throw new Error('fetch cancellation'); });
    await assert.rejects(platform.readMediaBytes(new URL('https://assets.invalid/shared.wasm'), controller.signal), error => error === reason);
  });
}
