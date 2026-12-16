import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

test('ES modules load virtual dependencies, share imports, and finish top-level await', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/value.mjs', new TextEncoder().encode('export const value = 42; export const identity = {};'));
  await writeFuseFile(fs, '/data.cjs', new TextEncoder().encode('module.exports = { suffix: "saved" };'));
  await writeFuseFile(fs, '/main.mjs', new TextEncoder().encode(`
    import fs, { writeFileSync } from 'node:fs';
    import { value, identity } from './value.mjs';
    import data from './data.cjs';
    const again = await import('./value.mjs');
    await new Promise(resolve => setTimeout(resolve, 1));
    writeFileSync('/result', value + ' ' + data.suffix);
    console.log(identity === again.identity, fs.readFileSync('/result', 'utf8'));
  `));
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['/main.mjs'], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'true 42 saved\n');
});

test('module eval accepts named builtin imports and reports rejected top-level await', async () => {
  let stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--input-type=module', '-e', `import { Buffer } from 'node:buffer'; await Promise.reject(new Error(Buffer.from('module failed').toString()));`],
    fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /module failed/);
});

test('a caught dynamic import cannot suppress module source limits', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/large.mjs', new TextEncoder().encode('export const value = ' + JSON.stringify('x'.repeat(1024))));
  let stderr = '';
  const result = await createNodeCommand({ limits: { sourceBytes: 512 } }).execute({
    command: 'node', args: ['--input-type', 'module', '-e', `try { await import('/large.mjs'); } catch {}`],
    fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /limit|budget/i);
});

test('unsettled top-level await fails without waiting for the execution deadline', async () => {
  let stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--input-type=module', '-e', 'await new Promise(() => {});'],
    fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 13);
  assert.match(stderr, /Warning: Detected unsettled top-level await/);
});
