import { readFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

test('Promise continuations finish filesystem writes before the command returns', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', `
      (async () => {
        const fs = require('fs');
        const value = await Promise.resolve('document bytes');
        fs.writeFileSync('/result', value);
        await Promise.resolve();
        console.log(fs.readFileSync('/result', 'utf8'));
      })()
    `],
    fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'document bytes\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'document bytes');
});

test('a rejected asynchronous entry reports its actual error', async () => {
  let stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', `(async () => { await Promise.resolve(); throw new Error('generation failed'); })()`],
    fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /generation failed/);
});

test('caller cancellation interrupts a self-scheduling Promise chain', async () => {
  const controller = new AbortController();
  const reason = new Error('stop document generation');
  const fs = createMemoryFuseFileSystem();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stdout = '';
  try {
    await assert.rejects(async () => createNodeCommand().execute({
      command: 'node', args: ['-e', `
        function again() { Promise.resolve().then(again); }
        Promise.resolve().then(() => { console.log('ready'); again(); });
      `],
      fs, cwd: '/', env: {}, signal: controller.signal,
      stdin: toByteSource(''), stdout: { async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
        timer = setTimeout(() => controller.abort(reason), 0);
      } }, stderr: { async write() {} },
    }), error => error === reason);
    assert.equal(stdout, 'ready\n');
  } finally { clearTimeout(timer); await fs.destroy(); }
});

test('a caught output limit in a Promise continuation still fails the command', async () => {
  let stderr = '';
  const result = await createNodeCommand({ limits: { outputBytes: 64 } }).execute({
    command: 'node', args: ['-e', `Promise.resolve().then(() => { try { console.log('x'.repeat(65)); } catch {} })`],
    fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /output limit exceeded/);
});

test('timers preserve microtask ordering and await callback filesystem writes', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', `
      const canceled = setTimeout(() => { throw new Error('canceled callback ran'); }, 0);
      clearTimeout(canceled);
      console.log('entry');
      Promise.resolve().then(() => console.log('microtask'));
      setTimeout((value) => {
        require('fs').writeFileSync('/timer', value);
        console.log('timer');
        Promise.resolve().then(() => console.log('timer microtask'));
        setImmediate(() => console.log('immediate'));
      }, 1, 'saved');
    `],
    fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'entry\nmicrotask\ntimer\ntimer microtask\nimmediate\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/timer')), 'saved');
});

test('canceling a command with a pending timer retires its callback', async () => {
  const controller = new AbortController();
  const reason = new Error('cancel pending timer');
  let stdout = '';
  let cancel: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(async () => createNodeCommand().execute({
      command: 'node', args: ['-e', `setTimeout(() => console.log('late output'), 1000); console.log('ready');`],
      fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: controller.signal,
      stdin: toByteSource(''), stdout: { async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
        cancel = setTimeout(() => controller.abort(reason), 1);
      } }, stderr: { async write() {} },
    }), error => error === reason);
    assert.equal(stdout, 'ready\n');
  } finally { clearTimeout(cancel); }
});

test('fs promises share bytes and identity with the synchronous filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', `
      (async () => {
        const fs = require('fs');
        const promises = require('node:fs/promises');
        console.log(promises === fs.promises);
        await promises.writeFile('/async', '00ff41', 'hex');
        console.log((await promises.readFile('/async')).toString('base64'));
        try { await promises.readFile('/missing'); } catch (error) { console.log(error.code); }
      })()
    `],
    fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'true\nAP9B\nENOENT\n');
  assert.deepEqual(await readFuseFile(fs, '/async'), new Uint8Array([0, 255, 65]));
});

for (const source of [
  `queueMicrotask(() => { throw new Error('callback failed'); });`,
  `setTimeout(async () => { await Promise.resolve(); throw new Error('callback failed'); }, 0);`,
  `const controller = new AbortController(); controller.signal.addEventListener('abort', () => { throw new Error('callback failed'); }); controller.abort();`,
]) {
  test(`asynchronous callback failures fail the command: ${source}`, async () => {
    let stderr = '';
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source],
      fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.match(stderr, /callback failed/);
  });
}

test('an uncaught microtask error retires timers before they can write files', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', `
      queueMicrotask(() => { throw 'microtask failed'; });
      setTimeout(() => require('fs').writeFileSync('/unexpected', 'late write'), 0);
    `],
    fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /microtask failed/);
  await assert.rejects(statFusePath(fs, '/unexpected'));
});
