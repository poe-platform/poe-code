import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeLimits } from './index.js';

async function run(source: string, limits?: Partial<NodeLimits>, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(limits ? { limits } : {}).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

const unlimited = { memoryBytes: Infinity, sourceBytes: Infinity, outputBytes: Infinity, fileBytes: Infinity,
  inputBytes: Infinity, operations: Infinity, timeoutMs: Infinity, cpuTimeMs: Infinity };

test('omitted and explicit unlimited policies allow more than 1000 host operations', async () => {
  for (const limits of [undefined, unlimited]) {
    const result = await run('for(let i=0;i<1100;i++) require("fs").existsSync("/absent"); console.log("ok");', limits);
    assert.deepEqual(result, { exitCode: 0, stdout: 'ok\n', stderr: '' });
  }
});

test('finite operation budgets still fail closed', async () => {
  const result = await run('for(let i=0;i<30;i++) require("fs").existsSync("/absent"); console.log("bad");', { operations: 10 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /operations limit exceeded/);
});

test('unlimited execution still yields to caller cancellation', async () => {
  const controller = new AbortController();
  const reason = new Error('cancel unlimited');
  const timer = setTimeout(() => controller.abort(reason), 100);
  try { await assert.rejects(run('while(true) {}', unlimited, controller.signal), error => error === reason); }
  finally { clearTimeout(timer); }
});

test('unlimited files remain confined to the virtual filesystem', async () => {
  assert.deepEqual(await run('console.log(require("fs").existsSync("/etc/passwd"));', unlimited),
    { exitCode: 0, stdout: 'false\n', stderr: '' });
});

test('omitted policies allow source, heap, files and output beyond their former defaults', async () => {
  const source = '/*' + 'a'.repeat(16 * 1024 * 1024) + `*/
    const heap = new Uint8Array(72 * 1024 * 1024);
    heap[heap.length - 1] = 42;
    const fs = require('fs');
    fs.writeFileSync('/large', Buffer.alloc(5 * 1024 * 1024, 97));
    console.log(heap[heap.length - 1], fs.readFileSync('/large').length);
    process.stdout.write('x'.repeat(1024 * 1024 + 1));
  `;
  const result = await run(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42 5242880\n' + 'x'.repeat(1024 * 1024 + 1));
});
