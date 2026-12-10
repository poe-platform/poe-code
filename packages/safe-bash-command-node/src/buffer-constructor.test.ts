import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options?: NodeCommandsOptions) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('legacy string Buffer constructors preserve document XML in each encoding', async () => {
  const result = await run(`
    for (const enc of ['utf8','utf16le','latin1','hex','base64','base64url']) {
      const text = enc === 'hex' ? '00ff2a' : enc.startsWith('base64') ? 'AP8q' : '<title>café 😀</title>';
      const bytes = new Buffer(text, enc);
      if (!Buffer.isBuffer(bytes) || !bytes.equals(Buffer.from(text, enc))) throw new Error(enc);
    }
    console.log(new Buffer('café 😀').toString(), new Buffer('').length);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'café 😀 0\n');
});

test('legacy Buffer constructors retain array copies, shared ArrayBuffer views and zero-filled allocations', async () => {
  const result = await run(`
    const values = new Uint8Array([1,2,3,4]);
    const copy = new Buffer(values), view = new Buffer(values.buffer,1,2);
    values[1] = 42;
    console.log(copy.toString('hex'), view.toString('hex'), new Buffer(4).toString('hex'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '01020304 2a03 00000000\n');
});

test('legacy Buffer string construction cannot swallow its encoding byte budget', async () => {
  const result = await run(`try { new Buffer('123456789'); } catch {} `, { limits: { fileBytes: 8 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /encoding limit exceeded/);
});

test('the explicit SafeJS adapter also preserves legacy string Buffer constructors', async () => {
  const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
  const { createNodeCommand } = await import('./commands/node/index.js');
  const runtime = { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) };
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand({ runtime }).execute({
      command: 'node', args: ['-e', `console.log(new Buffer('café 😀').toString(), new Buffer('00ff','hex').toString('hex'));`],
      fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'café 😀 00ff\n');
  } finally { await fs.destroy(); }
});
