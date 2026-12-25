import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

for (const runtime of [process.execPath, 'bun']) {
  for (const scenario of ['success', 'abort', 'deadline']) test(`original ImageMagick CPU ${scenario} on ${runtime}`, async () => {
    // A watchdog kill fails the test. Passing requires natural process exit,
    // including retirement of the worker that owns the original Wasm runtime.
    const { stdout, stderr } = await promisify(execFile)(runtime, [
      fileURLToPath(new URL('../scripts/cpu-regression.mjs', import.meta.url)), scenario,
    ], { timeout: 8000, killSignal: 'SIGKILL', env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' } });
    assert.equal(stderr, '');
    assert.equal(stdout.trim(), `ImageMagick ${scenario} passed`);
  });
}
