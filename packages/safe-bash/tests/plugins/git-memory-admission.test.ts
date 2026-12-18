import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createGitCommand } from '../../src/commands/git/index.js';

for (const args of [['--version'], ['status']]) {
  test(`bundled Git admits memory before ${args[0]} work`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error('Git working memory exhausted');
    let reservations = 0;
    await assert.rejects(createGitCommand().execute({
      command: 'git', args, cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdin: { async *[Symbol.asyncIterator]() { assert.fail('unexpected stdin read'); } },
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write() { assert.fail('unexpected diagnostic'); } },
    }), error => error === reason);
    assert.equal(reservations, 1);
  });
}

test('bundled Git releases admitted request and output storage', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let live = 0, peak = 0, stdout = '';
  const result = await createGitCommand().execute({
    command: 'git', args: ['--version'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      peak = Math.max(peak, live);
      return () => { live -= bytes; };
    } },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) {
      assert.ok(live > 0, 'output remains admitted during sink callbacks');
      stdout += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes) { assert.equal(bytes.length, 0); } },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(stdout.startsWith('git version '));
  assert.ok(peak > 0);
  assert.equal(live, 0);
});
