import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';
import { nodeInvocation } from './commands/node/options.js';

for (const selectors of [['-pe'], ['-p', '-e'], ['--print', '--eval']]) {
  for (const [source, expected] of [
    ['2+3', '5\n'],
    ['({count:2}).count', '2\n'],
    ['console.log("once"), ({count:2}).count', 'once\n2\n'],
  ] as const) {
    test(`node ${selectors.join(' ')} evaluates and prints ${source}`, async () => {
      let stdout = '', stderr = '';
      const result = await createNodeCommand().execute({
        command: 'node', args: [...selectors, source], fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, expected);
    });
  }
}

for (const args of [['-p', '2+3'], ['--print', '2+3'], ['-e', 'console.log(2+3)']]) {
  test(`node ${args.join(' ')} retains ordinary eval and print behavior`, async () => {
    let stdout = '', stderr = '';
    const result = await createNodeCommand().execute({
      command: 'node', args, fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(stdout, '5\n');
  });
}

test('QuickJS completion only offers executable options while SafeJS retains source maps', async () => {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--completion-bash'], fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stderr, '');
  assert.ok(stdout.includes('--check'));
  assert.ok(!stdout.includes('--enable-source-maps'));
  assert.ok(nodeInvocation(['--completion-bash'], undefined).output?.includes('--enable-source-maps'));
  assert.equal(nodeInvocation(['--enable-source-maps', '-e', '1'], undefined).sourceMaps, true);
});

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

test('unsupported CLI modes fail before reading stdin or changing virtual files', async () => {
  for (const flag of ['--enable-source-maps', '--test', '--inspect', '--v8-options', '--interactive']) {
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    const result = await createNodeCommand().execute({
      command: 'node', args: [flag, '-e', `require('fs').writeFileSync('/unexpected', 'bad')`],
      fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { assert.fail('unsupported options consumed stdin'); yield new Uint8Array(); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 9, flag);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(flag));
    await assert.rejects(statFusePath(fs, '/unexpected'));
  }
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

test('CLI usage errors have status nine and environment files consume the source budget', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/large.env', new TextEncoder().encode('VALUE=' + 'x'.repeat(1024)));
  for (const [args, exitCode] of [
    [['--eval'], 9], [['-pe'], 9], [['-p', '-e'], 9], [['--print', '--eval'], 9],
    [['--check', '-pe', '1'], 9], [['-pe', '1', '--check'], 9], [['-pe', '1', '-e', '2'], 9],
    [['--input-type=bad', '-e', '1'], 9], [['--env-file=/large.env', '-e', '1'], 1],
  ] as const) {
    const result = await createNodeCommand({ limits: { sourceBytes: 128 } }).execute({
      command: 'node', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, exitCode);
  }
});
