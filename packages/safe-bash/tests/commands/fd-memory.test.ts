import assert from 'node:assert/strict';
import test from 'node:test';
import { createFdCommand } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd refuses shared memory denial before batch invocation or output', async t => {
  const fs = await fixture({ a: '', b: '' });
  t.after(() => fs.destroy());
  const reason = new Error('caller memory exhausted');
  let reservations = 0;
  await assert.rejects(async () => createFdCommand().execute({
    command: 'fd', args: ['-I', '-X', 'echo', '{}'], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    memoryBudget: { reserve() { reservations++; throw reason; } },
    stdout: { async write() { assert.fail('unexpected output'); } },
    stderr: { async write() { assert.fail('unexpected diagnostic'); } },
    async invoke() { assert.fail('unexpected batch invocation'); },
  }), error => error === reason);
  assert.equal(reservations, 1);
});

test('bundled fd retains batch storage through invocation and releases it afterwards', async t => {
  const fs = await fixture({ a: '', 'sub/b': '' });
  t.after(() => fs.destroy());
  let live = 0, reservations = 0, releases = 0, invocations = 0;
  const result = await createFdCommand().execute({
    command: 'fd', args: ['-I', '-t', 'f', '-X', 'echo', '{}'], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    memoryBudget: { reserve(bytes) { live += bytes; reservations++; return () => { live -= bytes; releases++; }; } },
    stdout: { async write() { assert.fail('unexpected output'); } },
    stderr: { async write() { assert.fail('unexpected diagnostic'); } },
    async invoke(command, args) {
      assert.ok(live > 0); invocations++;
      assert.equal(command, 'echo'); assert.deepEqual(args, ['./a', './sub/b']);
      return {exitCode: 0};
    },
  });
  assert.equal(result.exitCode, 0); assert.equal(invocations, 1);
  assert.ok(reservations > 0); assert.equal(releases, reservations); assert.equal(live, 0);
});
