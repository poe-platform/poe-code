import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

for (const runtime of [process.execPath, 'bun']) {
  for (const scenario of ['deadline', 'abort', 'threads', 'filesystem', 'stdin', 'empty-stdin', 'shared', 'repeated', 'pstore']) test(`real Ruby ${scenario} on ${runtime}`, async () => {
    // Killing a hung process fails the test. Success requires natural exit, so
    // an unresolved cleanup or a surviving worker cannot masquerade as a pass.
    // The outer watchdog also covers cold host Wasm compilation and process
    // shutdown; the command's own deadline remains 3 seconds.
    const { stdout, stderr } = await promisify(execFile)(runtime, [
      fileURLToPath(new URL('../scripts/runtime-regression.mjs', import.meta.url)),
      scenario,
    ], { timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(stderr, '');
    assert.ok(stdout.includes(`Ruby ${scenario} passed`));
  });
}
