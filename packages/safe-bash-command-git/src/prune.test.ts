import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

test('prune preserves committed nested files and removes an unreferenced blob', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/sub/deep', { recursive: true });
  const command = createGitCommand();
  const run = async (args: string[]) => {
    let stdout = '', stderr = '';
    const result = await command.execute({ command: 'git', args, cwd: '/repo', env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    return stdout;
  };
  await run(['init', '-b', 'main']);
  await writeFuseFile(fs, '/repo/sub/deep/file', new TextEncoder().encode('committed\n'));
  await run(['add', '.']);
  await run(['commit', '-m', 'nested file']);
  await writeFuseFile(fs, '/repo/unused', new TextEncoder().encode('unreferenced\n'));
  const dangling = (await run(['hash-object', '-w', 'unused'])).trim();
  assert.equal(await run(['prune', '--expire=now', '-v']), `${dangling} blob\n`);
  assert.equal(await run(['show', 'HEAD:sub/deep/file']), 'committed\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/sub/deep/file')), 'committed\n');
  await assert.rejects(statFusePath(fs, `/repo/.git/objects/${dangling.slice(0, 2)}/${dangling.slice(2)}`));
  assert.equal(await run(['prune', '--expire=now', '-v']), '');
});
