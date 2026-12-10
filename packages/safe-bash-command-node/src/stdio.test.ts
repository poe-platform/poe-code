import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';

test('Node stdio descriptors preserve bytes, consume stdin once and respect encodings', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const bytes = Uint8Array.of(0, 255, 128, 65, 10);
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `
        const fs = require('node:fs');
        const input = fs.readFileSync(0);
        if (fs.readFileSync(0).length !== 0) throw new Error('stdin replayed');
        process.stdout.write(input); fs.writeFileSync(1, input);
        process.stderr.write('ff00', 'hex'); fs.writeFileSync(2, input);
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(bytes), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(Buffer.concat(stdout), Buffer.concat([bytes, bytes]));
    assert.deepEqual(Buffer.concat(stderr), Buffer.concat([Buffer.from([255, 0]), bytes]));
  } finally { await fs.destroy(); }
});

test('stdin source is not replayed as program input', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-'], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(`console.log(require('fs').readFileSync(0).length)`),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, '0\n');
  } finally { await fs.destroy(); }
});

test('a caught oversized stdin read still fails the invocation and retires its producer', async () => {
  const fs = createMemoryFuseFileSystem();
  let closed = 0, stderr = '';
  try {
    const result = await createNodeCommand({ limits: { fileBytes: 8 } }).execute({
      command: 'node', args: ['-e', `try { require('fs').readFileSync(0); } catch(e) {} 42;`],
      fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { try { yield new Uint8Array(9); } finally { closed++; } } },
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /input limit exceeded/);
    assert.equal(closed, 1);
  } finally { await fs.destroy(); }
});

test('stdin cancellation preserves the caller reason and closes cooperative input', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error('stop input');
  let closed = 0;
  try {
    await assert.rejects(async () => createNodeCommand().execute({
      command: 'node', args: ['-e', `require('fs').readFileSync(0)`],
      fs, cwd: '/', env: {}, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield Uint8Array.of(1); controller.abort(reason); controller.signal.throwIfAborted(); }
        finally { closed++; }
      } },
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write() { assert.fail('caller cancellation is not a diagnostic'); } },
    }), (error: unknown) => error === reason);
    assert.equal(closed, 1);
  } finally { await fs.destroy(); }
});
