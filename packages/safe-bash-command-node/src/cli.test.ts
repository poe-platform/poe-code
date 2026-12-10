import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';

test('default Node preserves preloads, environment files and argument parsing', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/settings.env', new TextEncoder().encode('KEEP=file\nVALUE="from file"\n'));
  await writeFuseFile(fs, '/preload.cjs', new TextEncoder().encode(`globalThis.preloaded = 42;`));
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--env-file=/settings.env', '--env-file-if-exists=/absent', '-r/preload.cjs',
      '-e', 'console.log(preloaded, process.env.KEEP, process.env.VALUE, process.argv.slice(1).join(":"));', '--', '--version', 'tail'],
    fs, cwd: '/', env: { KEEP: 'shell' }, signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, '42 shell from file --version:tail\n');
});

test('syntax checking parses CJS and ESM without executing effects or resolving imports', async () => {
  const fs = createMemoryFuseFileSystem();
  const cases = [
    ['/valid.cjs', `require('fs').writeFileSync('/unexpected', 'bad');`, 0],
    ['/valid.mjs', `import { value } from 'absent'; throw value;`, 0],
    ['/invalid.cjs', `const = 1`, 1],
  ] as const;
  for (const [filename, source, exitCode] of cases) {
    await writeFuseFile(fs, filename, new TextEncoder().encode(source));
    let stderr = '';
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--check', filename], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write() { assert.fail('syntax check output'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, exitCode, stderr);
  }
  await assert.rejects(statFusePath(fs, '/unexpected'));
});

test('CLI usage errors have status two and environment files consume the source budget', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/large.env', new TextEncoder().encode('VALUE=' + 'x'.repeat(1024)));
  for (const [args, exitCode] of [[['--eval'], 2], [['--input-type=bad', '-e', '1'], 2], [['--env-file=/large.env', '-e', '1'], 1]] as const) {
    const result = await createNodeCommand({ limits: { sourceBytes: 128 } }).execute({
      command: 'node', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, exitCode);
  }
});
