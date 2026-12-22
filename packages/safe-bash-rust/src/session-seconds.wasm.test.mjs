import assert from 'node:assert/strict';
import test from 'node:test';
import { RustWasmBash } from './index.js';
import { Shell, agentCommands } from '@poe-platform/safe-bash';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';

test('session snapshots never advance a restored SECONDS origin during execution', async t => {
  let now = 1700000000000;
  t.mock.method(Date, 'now', () => ++now);
  const rust = new RustWasmBash({cwd: '/'});
  const origin = now - 1000000;
  try {
    const session = rust.createSession({cwd: '/', secondsOrigin: origin});
    for (let turn = 0; turn < 3; turn++) {
      const result = await session.exec(':');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(session.state.secondsOrigin, origin);
    }
    await session.exec('SECONDS=10');
    assert.ok(session.state.secondsOrigin > origin, 'explicit assignment resets the origin');
    const reset = session.state.secondsOrigin;
    await session.exec(':');
    assert.equal(session.state.secondsOrigin, reset);
  } finally { await rust.dispose(); }
});

for (const direction of ['JavaScript to Rust', 'Rust to JavaScript', 'Rust to Rust']) {
  for (const [setup, expected] of [
    ['SECONDS=1000', '1005'],
    ['unset SECONDS', 'unset'],
    ['unset SECONDS; SECONDS=plain', 'plain'],
  ]) {
    test(`session SECONDS survives ${direction}: ${setup}`, async t => {
      t.mock.timers.enable({apis: ['Date'], now: 1700000000000});
      const js = new Shell({fs: createMemoryFuseFileSystem(), cwd: '/'}).use(agentCommands());
      const rust = new RustWasmBash({cwd: '/'});
      try {
        const from = direction.startsWith('JavaScript') ? js : rust;
        const to = direction.endsWith('JavaScript') ? js : rust;
        const session = from.createSession();
        const configured = await session.exec(setup);
        assert.equal(configured.exitCode, 0, configured.stderr);
        const snapshot = JSON.parse(JSON.stringify(session.state));
        t.mock.timers.tick(5000);
        const restored = to.createSession(snapshot);
        const result = await restored.exec('printf "%s\\n" "${SECONDS-unset}"');
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected + '\n');
      } finally {
        await js.dispose();
        await rust.dispose();
      }
    });
  }
}
