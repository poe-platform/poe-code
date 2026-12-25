import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { loadMediaAssets as browserAssets } from '../dist/platform.browser.js';
import { loadMediaAssets as nodeAssets } from '../dist/platform.node.js';

for (const platform of ['node', 'browser'] as const) {
  test(`${platform} forwards cancellation and waits for asset reads to settle`, async t => {
    const controller = new AbortController(), reason = new Error('cancel loading');
    const pending = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
    let assetSignal: AbortSignal | undefined, sourceSignal: AbortSignal | undefined, settled = false;
    if (platform === 'node') {
      t.mock.method(fs, 'readFile', async (_url: URL, options: { signal?: AbortSignal }) => {
        sourceSignal = options.signal;
        return 'trusted glue';
      });
      syncBuiltinESMExports();
      t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    } else t.mock.method(globalThis, 'fetch', async (_url: URL, options?: RequestInit) => {
      sourceSignal = options?.signal ?? undefined;
      return new Response('trusted glue');
    });
    const load = platform === 'node' ? nodeAssets : browserAssets;
    const result = load(new URL('https://assets.invalid/'), 'tool', (_url, signal) => {
      assetSignal = signal;
      return pending.promise;
    }, controller.signal).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
    await setImmediate();
    controller.abort(reason);
    await setImmediate();
    assert.equal(settled, false, 'do not release an admitted load while its byte loader is pending');
    pending.resolve(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
    const outcome = await result;
    assert.equal(assetSignal?.aborted, true);
    assert.equal(sourceSignal?.aborted, true);
    assert.ok('error' in outcome);
    assert.equal(outcome.error, reason);
  });
}

test('browser asset failure waits for the other fetch before rejecting', async t => {
  const reason = new Error('source failed'), pending = Promise.withResolvers<Response>();
  let settled = false;
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname.endsWith('.cjs')) throw reason;
    return pending.promise;
  });
  const result = browserAssets(new URL('https://assets.invalid/'), 'tool').then(
    () => { settled = true; assert.fail('unexpected assets'); },
    error => { settled = true; return error; },
  );
  await setImmediate();
  const early = settled;
  pending.resolve(new Response(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)));
  assert.equal(await result, reason);
  assert.equal(early, false, 'all initiated reads must settle before admission can be released');
});
