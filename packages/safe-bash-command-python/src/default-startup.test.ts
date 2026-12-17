import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { bindFileOutputBudget } from 'safe-bash-contracts/filesystem-output-budget';
import { createPythonCommands } from './index.js';

// CPython 3.12: imports write __pycache__ by default; -B and
// PYTHONDONTWRITEBYTECODE suppress it, while -E ignores that environment setting.
for (const { name, flags, env, disabled } of [
  { name: 'default', flags: [], env: {}, disabled: 0 },
  { name: '-B', flags: ['-B'], env: {}, disabled: 1 },
  { name: 'environment', flags: [], env: { PYTHONDONTWRITEBYTECODE: '1' }, disabled: 1 },
  { name: '-E', flags: ['-E'], env: { PYTHONDONTWRITEBYTECODE: '1' }, disabled: 0 },
] satisfies { name: string; flags: string[]; env: Record<string, string>; disabled: number }[]) {
  test(`default Python preserves ${name} import bytecode behavior`, async () => {
    const fs = createMemoryFuseFileSystem();
    const cleanups: (() => void | Promise<void>)[] = [];
    try {
      await mkdirFusePath(fs, '/work');
      await writeFuseFile(fs, '/work/answer.py', new TextEncoder().encode('value = 42\n'));
      let stdout = '', stderr = '', written = 0;
      const source = 'import sys, answer\nprint(sys.flags.dont_write_bytecode, answer.value)';
      const context: CommandContext = {
        registerCleanup: cleanup => { cleanups.push(cleanup); },
        command: 'python3', args: [...flags, '-c', source], cwd: '/work', env, fs,
        signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      };
      bindFileOutputBudget(context, sink => sink, async (bytes, write) => { written += bytes.length; return write(); });
      const result = await createPythonCommands()[1]!.execute(context);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, `${disabled} 42\n`);
      const cache = '/work/__pycache__/answer.cpython-312.pyc';
      if (disabled) {
        await assert.rejects(statFusePath(fs, cache), { code: 'ENOENT' });
        assert.equal(written, 0);
      } else {
        const bytes = await readFuseFile(fs, cache);
        assert.ok(bytes.length > 16, 'import writes a bytecode header and code object');
        assert.equal(written, bytes.length, 'cache writes count against the shell file budget');
      }
    } finally {
      for (const cleanup of cleanups) await cleanup();
      await fs.destroy();
    }
  });
}

for (const command of createPythonCommands()) {
  test(`default ${command.name} preserves its original invocation`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = '', stderr = '';
      const args = ['-B', '-c', 'import sys, json; print(json.dumps(sys.orig_argv))', 'argument'];
      const result = await command.execute({
        command: command.name, args, cwd: '/', env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), [command.name, ...args]);
    } finally {
      await fs.destroy();
    }
  });
}
