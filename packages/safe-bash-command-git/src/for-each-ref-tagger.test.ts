import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

test('published Git engine renders tagger fields and preserves lightweight refs', async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createGitCommand();
  const run = async (args: string[]) => {
    let stdout = '', stderr = '';
    const result = await command.execute({
      command: 'git', args, cwd: '/repo', fs,
      env: { GIT_COMMITTER_DATE: '946684801 +0530' },
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext);
    return [result.exitCode, stdout, stderr] as const;
  };
  try {
    await mkdirFusePath(fs, '/repo');
    for (const args of [
      ['init', '-b', 'main'],
      ['config', 'user.name', 'Audit User'],
      ['config', 'user.email', 'audit@example.invalid'],
      ['commit', '--allow-empty', '-m', 'Commit subject'],
      ['tag', 'light'],
      ['tag', '-a', 'v1', '-m', 'Version one'],
    ]) {
      const [status, , stderr] = await run(args);
      assert.equal(status, 0, stderr);
    }
    const paths = ['HEAD', 'refs/heads/main', 'refs/tags/light', 'refs/tags/v1'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`)));
    // Recorded native Git fields, including the stored timezone and the passing controls.
    for (const [field, expected] of [
      ['taggername', 'Audit User\n'],
      ['taggeremail', '<audit@example.invalid>\n'],
      ['taggerdate:iso-strict', '2000-01-01T05:30:01+05:30\n'],
      ['subject', 'Version one\n'],
      ['objecttype', 'tag\n'],
    ]) {
      assert.deepEqual(await run(['for-each-ref', 'refs/tags/v1', `--format=%(${field})`]), [0, expected, '']);
    }
    assert.deepEqual(await run([
      'for-each-ref', '--sort=refname',
      '--format=%(refname:short)|%(taggername)|%(taggeremail)|%(taggerdate:iso-strict)|%(subject)|%(objecttype)',
    ]), [0, 'main||||Commit subject|commit\nlight||||Commit subject|commit\nv1|Audit User|<audit@example.invalid>|2000-01-01T05:30:01+05:30|Version one|tag\n', '']);
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`))), before);
  } finally {
    await fs.destroy();
  }
});
