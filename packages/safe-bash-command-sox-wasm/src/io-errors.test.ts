import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, stdin = '') {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('SoX fails when normalization cannot write its temporary file', async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const generated = await run(createSoxCommand(), ['-D', '-n', '-r', '8000', '/tone.wav', 'synth', '0.1', 'sine', '440'], fs);
    assert.equal(generated.exitCode, 0, generated.stderr);
    const input = await readFuseFile(fs, '/tone.wav');
    assert.ok(fs.write);
    const write = fs.write.bind(fs);
    let refusals = 0;
    const refused = t.mock.fn(async (...args: Parameters<typeof write>) => {
      if (args[3].byteLength > 64) { refusals++; throw new FsError('EFBIG'); }
      return write(...args);
    });
    fs.write = refused;
    for (const verbosity of [[], ['-V0']]) {
      const result = await run(createSoxCommand(), [...verbosity, '/tone.wav', '/normalized.wav', 'norm', '-3'], fs);
      assert.ok(refusals > 0, 'the filesystem must refuse a write');
      refusals = 0;
      assert.notEqual(result.exitCode, 0, 'a temporary write failure must not report successful normalization');
      if (verbosity.length === 0) assert.ok(result.stderr.includes('error writing temporary file'), result.stderr);
      await assert.rejects(readFuseFile(fs, '/normalized.wav'), { code: 'ENOENT' });
      assert.deepEqual(await readFuseFile(fs, '/tone.wav'), input);
    }
    fs.write = write;
    const recovery = await run(createSoxCommand(), ['/tone.wav', '/recovered.wav', 'norm', '-3'], fs);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
  } finally { await fs.destroy(); }
});
