import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

// Author/committer headers and reflog metadata recorded with native Git 2.56.1.
const cases = JSON.parse(readFileSync(new URL('../tests/fixtures/stash-metadata.json', import.meta.url), 'utf8')) as {
  id: string;
  env: Record<string, string>;
  expected: { identity: string; timestamp: string; timezone: string; message: string; author: string; committer: string };
}[];

for (const { id, env, expected } of cases) {
  test(`stash creation preserves native metadata through WASM: ${id}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const command = createGitCommand();
      const run = async (args: string[], env: Record<string, string> = {}) => {
        let stdout = '', stderr = '';
        const result = await command.execute({ command: 'git', args, cwd: '/repo', env, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
        } as CommandContext);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        return stdout;
      };
      await run(['init', '-b', 'main']);
      await run(['config', 'user.name', 'Configured User']);
      await run(['config', 'user.email', 'configured@example.invalid']);
      await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode('base\n'));
      await run(['add', 'alpha.txt']);
      await run(['commit', '-m', 'initial']);
      await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode('staged\n'));
      await run(['add', 'alpha.txt']);
      await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode('sixth gamma\n'));
      assert.equal(await run(['stash', 'push', '-q', '-m', 'sixth gamma'], env), '');
      const oid = (await run(['rev-parse', 'refs/stash'])).trim();
      for (const revision of [oid, `${oid}^2`]) {
        const object = await run(['cat-file', '-p', revision]);
        assert.ok(object.split('\n').includes(expected.author), object);
        assert.ok(object.split('\n').includes(expected.committer), object);
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/.git/logs/refs/stash')),
        `${'0'.repeat(40)} ${oid} ${expected.identity} ${expected.timestamp} ${expected.timezone}\t${expected.message}\n`);
      assert.equal(await run(['stash', 'list']), `stash@{0}: ${expected.message}\n`);
      assert.equal(await run(['show', `${oid}:alpha.txt`]), 'sixth gamma\n');
      assert.equal(await run(['show', `${oid}^2:alpha.txt`]), 'staged\n');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/alpha.txt')), 'base\n');
      assert.equal(await run(['status', '--porcelain']), '');
      await run(['stash', 'apply', '--index']);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/alpha.txt')), 'sixth gamma\n');
      assert.equal(await run(['show', ':alpha.txt']), 'staged\n');
    } finally {
      await fs.destroy();
    }
  });
}
