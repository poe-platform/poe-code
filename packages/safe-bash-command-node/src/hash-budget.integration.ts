import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../safe-bash/src/shell/shell.js';
import { ShellLimitError } from '../../safe-bash/src/shell/types.js';
import { nodeCommands } from './index.js';

for (const mode of ['single update', 'budget failure', 'host cancellation']) {
  test(`4 MiB hashing respects a 100 ms shell budget: ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: '/', env: {} }).use(nodeCommands({ limits: {
      operations: 10000, memoryBytes: 128 * 1024 * 1024, fileBytes: 16 * 1024 * 1024,
    } }));
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    assert.equal((await shell.exec('node -e "0"')).exitCode, 0);
    const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
    const controller = new AbortController();
    const reason = new Error('cancel hash');
    let stdout = '', stderr = '', callbackAt = 0;
    const start = performance.now();
    const timer = mode === 'host cancellation' ? setTimeout(() => {
      callbackAt = performance.now() - start;
      controller.abort(reason);
    }, 100) : undefined;
    try {
      const pending = shell.exec(`node -e '
        const crypto = require("crypto"), data = Buffer.alloc(4194304, 120);
        const hash = crypto.createHash("sha256");
        for (let i = 0; i < ${mode === 'single update' ? 1 : 100}; i++) hash.update(data);
        console.log(hash.digest("hex"));
      '`, {
        signal: controller.signal,
        limits: { maxCpuMs: mode === 'host cancellation' ? Infinity : 100, maxWallClockMs: 60000 },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const result = await pending.then(value => ({ value }), error => ({ error }));
      const elapsed = performance.now() - start;
      // A broad overshoot guard, not a throughput assertion: the old transfer took >1 s.
      assert.ok(elapsed < 500, `100 ms boundary took ${elapsed.toFixed(1)} ms`);
      if (mode === 'single update' && 'value' in result) {
        assert.equal(result.value.exitCode, 0, stderr);
        assert.equal(stdout, 'baa7a6d36ffa957552df230235c2d51d735f28d49c58a5f3438a3a973a25a37d\n');
      } else {
        assert.ok('error' in result);
        if (mode === 'host cancellation') {
          assert.equal(result.error, reason);
          assert.ok(callbackAt > 0 && callbackAt < 500);
        } else {
          assert.ok(result.error instanceof ShellLimitError);
          assert.match(result.error.message, /maxCpuMs/);
        }
        assert.equal(stdout, '');
      }
      assert.equal(stderr, '');
      assert.equal(dispose.mock.callCount(), 1);
      const vm = dispose.mock.calls[0]!.this;
      assert.ok(vm instanceof QuickJSAsyncContext);
      assert.equal(vm.alive, false);
      t.diagnostic(`${mode}: ${elapsed.toFixed(1)} ms, cancellation callback ${callbackAt.toFixed(1)} ms`);
    } finally { clearTimeout(timer); }
    assert.equal((await shell.exec('node -p "42"')).stdout, '42\n', 'failure does not poison the next runtime');
  });
}
