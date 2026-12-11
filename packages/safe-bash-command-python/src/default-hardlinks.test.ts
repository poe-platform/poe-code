import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem, linkFusePath, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { bindFileOutputBudget } from 'safe-bash-contracts/filesystem-output-budget';
import { createPythonCommands } from './index.js';

for (const backend of ['memory', 'overlay'] as const) {
  for (const operation of ['write', 'truncate', 'replace', 'rename'] as const) {
    test(`default Python preserves existing hardlinks during ${operation} on ${backend}`, async () => {
      const lower = createMemoryFuseFileSystem();
      const upper = createMemoryFuseFileSystem();
      const fs = backend === 'memory' ? lower : createOverlayFuseFileSystem({ lower, upper });
      const cleanups: (() => void | Promise<void>)[] = [];
      try {
        await mkdirFusePath(fs, '/work');
        await mkdirFusePath(fs, '/work/nested');
        await writeFuseFile(fs, '/work/a', new TextEncoder().encode('old-content'));
        await linkFusePath(fs, '/work/a', '/work/nested/b');
        await writeFuseFile(fs, '/work/independent', new TextEncoder().encode('old-content'));
        assert.equal((await statFusePath(fs, '/work/a')).nlink, 2n);
        const source = {
          write: 'with open("a", "r+b") as f:\n f.write(b"NEW"); f.flush()',
          truncate: 'with open("nested/b", "wb") as f:\n f.write(b"NEW"); f.flush()',
          replace: 'os.unlink("a")\nwith open("a", "wb") as f:\n f.write(b"NEW"); f.flush()',
          rename: 'os.rename("a", "renamed")\nwith open("renamed", "r+b") as f:\n f.write(b"NEW"); f.flush()',
        }[operation];
        const first = operation === 'rename' ? 'renamed' : 'a';
        let stdout = '', stderr = '', written = 0;
        const context: CommandContext = {
          command: 'python3', args: ['-c', `import os\n${source}\nprint(open("${first}", "rb").read())\nprint(open("nested/b", "rb").read())`],
          cwd: '/work', env: {}, fs, signal: new AbortController().signal,
          registerCleanup: cleanup => { cleanups.push(cleanup); },
          stdin: toByteSource(''), stdinIsDefault: true,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        };
        bindFileOutputBudget(context, sink => sink, async (bytes, write) => { written += bytes.length; return write(); });
        const result = await createPythonCommands()[1]!.execute(context);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const expected = operation === 'write' || operation === 'rename' ? 'NEW-content' : 'NEW';
        const alias = operation === 'replace' ? 'old-content' : expected;
        assert.equal(stdout, `b'${expected}'\nb'${alias}'\n`);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/' + first)), expected);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/nested/b')), alias);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/independent')), 'old-content');
        assert.equal((await statFusePath(fs, '/work/nested/b')).nlink, operation === 'replace' ? 1n : 2n);
        assert.equal(written, expected.length, 'each changed inode is charged once');
      } finally {
        for (const cleanup of cleanups) await cleanup();
        for (const instance of new Set([fs, lower, upper])) await instance.destroy();
      }
    });
  }
}

test('default Python counts shared hardlink bytes once when importing, growing and exporting snapshots', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/a', new Uint8Array(20 * 1024 * 1024));
    await linkFusePath(fs, '/a', '/b');
    let stderr = '';
    const result = await createPythonCommands()[1]!.execute({
      command: 'python3', args: ['-c', 'with open("a", "ab") as f:\n f.write(b"x")\nassert open("b", "rb").read()[-1:] == b"x"'],
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(''), stdinIsDefault: true,
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal((await statFusePath(fs, '/a')).size, 20n * 1024n * 1024n + 1n);
    assert.deepEqual(await readFuseFile(fs, '/a'), await readFuseFile(fs, '/b'));
  } finally {
    await fs.destroy();
  }
});
