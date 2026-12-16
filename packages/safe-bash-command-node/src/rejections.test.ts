import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('unreturned rejected Promises fail the invocation after microtasks drain', async () => {
  for (const source of [
    `Promise.reject(new Error('unhandled generation failure')); console.log('entry');`,
    `Promise.resolve().then(() => { throw new Error('unhandled generation failure'); }); console.log('entry');`,
    `(async () => { await Promise.resolve(); throw new Error('unhandled generation failure'); })(); console.log('entry');`,
  ]) {
    const result = await run(source);
    assert.equal(result.exitCode, 1, source);
    assert.match(result.stderr, /unhandled generation failure/);
  }
});

test('rejections handled in the same microtask turn remain successful', async () => {
  const result = await run(`
    Promise.reject(new Error('immediate')).catch(() => console.log('handled'));
    const later = Promise.reject(new Error('microtask'));
    queueMicrotask(() => later.catch(() => console.log('later')));
    Promise.reject(new Error('chained')).then(() => {}).catch(() => console.log('chain'));
    console.log('entry');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'entry\nhandled\nlater\nchain\n');
});

test('an unhandled rejection prevents later timer side effects', async () => {
  const result = await run(`
    Promise.reject(new Error('stop before timers'));
    setTimeout(() => console.log('must not run'), 1);
  `);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /stop before timers/);
  assert.equal(result.stdout, '');
});

test('primitive rejection reasons still produce a failing status', async () => {
  for (const reason of ['7', 'null', 'undefined', 'false', '42n']) {
    const result = await run(`Promise.reject(${reason}); void 0;`);
    assert.equal(result.exitCode, 1, reason);
    assert.match(result.stderr, /UnhandledPromiseRejection/);
    assert.match(result.stderr, /ERR_UNHANDLED_REJECTION/);
  }
});

test('Promise combinators and awaited catches consume their rejections', async () => {
  const result = await run(`
    (async () => {
      const settled = await Promise.allSettled([Promise.reject('one'), Promise.resolve('two')]);
      console.log(settled.map(item => item.status).join(','));
      try { await Promise.any([Promise.reject('a'), Promise.reject('b')]); }
      catch(error) { console.log(error.errors.join(',')); }
      try { await Promise.reject('caught await'); } catch(error) { console.log(error); }
    })();
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'rejected,fulfilled\na,b\ncaught await\n');
});

test('the first unhandled rejection wins and timer-created rejection fails before later timers', async () => {
  const multiple = await run(`Promise.reject(new Error('first failure')); Promise.reject(new Error('second failure')); void 0;`);
  assert.equal(multiple.exitCode, 1);
  assert.match(multiple.stderr, /first failure/);
  assert.doesNotMatch(multiple.stderr, /second failure/);
  const timer = await run(`
    setTimeout(() => { Promise.reject(new Error('timer rejection')); }, 1);
    setTimeout(() => console.log('late'), 1);
  `);
  assert.equal(timer.exitCode, 1);
  assert.match(timer.stderr, /timer rejection/);
  assert.equal(timer.stdout, '');
});
