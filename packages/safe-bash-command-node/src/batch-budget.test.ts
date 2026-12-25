import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for (const renew of [false, true]) test(`host can renew batch budgets without losing guest state: ${renew}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let now = 0, reset!: () => void, stdout = '', stderr = '';
  t.mock.method(performance, 'now', () => now);
  const result = await createNodeCommand({
    limits: { outputBytes: 4, timeoutMs: 100, cpuTimeMs: 1000 },
    onExecution(renewLimits) { reset = renewLimits; }
  }).execute({
    command: 'node', args: ['-e', `let serial = 0; for (let i = 0; i < 4; i++) console.log(++serial);`],
    fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) {
      now++;
      stdout += new TextDecoder().decode(bytes);
      t.mock.timers.tick(40);
      if (renew) reset();
    } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, renew ? 0 : 1, stderr);
  assert.equal(stdout, renew ? '1\n2\n3\n4\n' : '1\n2\n');
  if (renew) assert.equal(stderr, '');
  assert.throws(() => reset(), /finished/);
});

for (const renew of [false, true]) test(`active execution allowance is renewed only by the host: ${renew}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let now = 0, armed = false, reset!: () => void, stdout = '', stderr = '';
  t.mock.method(performance, 'now', () => armed ? ++now : now);
  const result = await createNodeCommand({
    limits: { cpuTimeMs: 30 },
    onExecution(renewLimits) { reset = renewLimits; }
  }).execute({
    command: 'node', args: ['-e', `console.log('start'); for (let i = 0; i < 20; i++) console.log(i);`],
    fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); armed = true; if (renew) reset(); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, renew ? 0 : 1, stderr);
  if (renew) assert.ok(stdout.endsWith('19\n'));
  else assert.match(stderr, /active execution time limit/);
});

test('renewal cannot clear caller cancellation', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController(), reason = new Error('cancelled');
  let reset!: () => void;
  await assert.rejects(async () => createNodeCommand({ onExecution(renewLimits) { reset = renewLimits; } }).execute({
    command: 'node', args: ['-e', `console.log('start'); while (true) {}`],
    fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
    stdout: { async write() { controller.abort(reason); assert.throws(() => reset(), error => error === reason); } },
    stderr: { async write() { assert.fail('cancellation must propagate'); } }
  }), error => error === reason);
});

for (const inputBytes of [undefined, 32]) test(`stdin transport does not enlarge file access: ${inputBytes}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const { writeFuseFile } = await import('@poe-code/safe-fs/runtime-core');
  await writeFuseFile(fs, '/large', new TextEncoder().encode('123456789'));
  let stdout = '', stderr = '';
  const result = await createNodeCommand({ limits: { fileBytes: 8, ...(inputBytes === undefined ? {} : { inputBytes }) } }).execute({
    command: 'node', args: ['-e', `const fs = require('fs'); const chunk = Buffer.alloc(8); let size = 0, count; while ((count = fs.readSync(0, chunk))) size += count; console.log(size); fs.readFileSync('/large');`],
    fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource('123456789'),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, inputBytes === undefined ? '' : '9\n', stderr);
  assert.match(stderr, inputBytes === undefined ? /input limit/ : /file too large|file limit/);
});
