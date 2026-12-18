import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { Shell } from '../../src/shell/shell.js';
import { createGitCommand, gitCommands } from '../../src/commands/git/index.js';

for (const args of [['--version'], ['status']]) {
  test(`bundled Git admits memory before ${args[0]} work`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error('Git working memory exhausted');
    let reservations = 0;
    await assert.rejects(Promise.resolve(createGitCommand().execute({
      command: 'git', args, cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdin: { [Symbol.asyncIterator]() { assert.fail('unexpected stdin read'); } },
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write() { assert.fail('unexpected diagnostic'); } },
    })), error => error === reason);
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

test('bundled Git admits the engine heap against the shell memory limit', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(gitCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  // Plenty for a tiny version request, less than the engine's initial pages.
  await assert.rejects(shell.exec('git --version', { limits: { maxMemoryBytes: 65536 } }), { limit: 'maxMemoryBytes' });
  const result = await shell.exec('git --version');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith('git version '));
});
