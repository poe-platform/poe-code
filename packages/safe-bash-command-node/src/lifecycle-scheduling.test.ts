import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    await assert.rejects(statFusePath(fs, '/unexpected'), { code: 'ENOENT' });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('interval handles retain identity, refresh, ref state and numeric cancellation', async () => {
  const result = await run(`
    const t = require('node:timers');
    const canceled = t.setTimeout(() => { throw Error('canceled'); }, 1);
    t.clearInterval(+canceled);
    let count = 0;
    const interval = t.setInterval(function(value) {
      console.log(value, ++count, this === interval);
      if (count === 2) clearTimeout(interval);
    }, 1, 'tick');
    console.log(typeof interval, interval.hasRef(), interval.unref() === interval,
      interval.hasRef(), interval.ref() === interval, interval.refresh() === interval);
    setTimeout(() => console.log('unreferenced'), 10000).unref();
  `);
  assert.deepEqual(result, { exitCode: 0, stdout: 'object true true false true true\ntick 1 true\ntick 2 true\n', stderr: '' });
});

test('a timeout can be refreshed after firing and immediates have a separate check queue', async () => {
  const result = await run(`
    let count = 0;
    const timer = setTimeout(() => { console.log('timeout', ++count); if (count === 1) timer.refresh(); }, 1);
    setImmediate(() => {
      setTimeout(() => console.log('later timer'), 20);
      setImmediate(() => console.log('next immediate'));
      console.log('immediate');
    });
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.includes('timeout 2\n'), true);
  assert.ok(result.stdout.indexOf('next immediate') < result.stdout.indexOf('later timer'));
});

test('promise timers yield values, cancel with AbortError and clean up interval iterators', async () => {
  const result = await run(`
    (async () => {
      const timers = require('node:timers/promises');
      console.log(await timers.setTimeout(1, 'timeout'));
      console.log(await timers.setImmediate('immediate'));
      let count = 0;
      for await (const value of timers.setInterval(1, 'interval')) { console.log(value); if (++count === 2) break; }
      const controller = new AbortController();
      const pending = timers.setTimeout(10000, null, {signal:controller.signal});
      controller.abort('stop');
      try { await pending; } catch (error) { console.log(error.name, error.code, error.cause); }
      await timers.scheduler.yield();
      await timers.scheduler.wait(1);
      console.log('done');
    })();
  `);
  assert.deepEqual(result, { exitCode: 0, stdout: 'timeout\nimmediate\ninterval\ninterval\nAbortError ABORT_ERR stop\ndone\n', stderr: '' });
});

test('beforeExit repeats only after newly scheduled work and precedes exit', async () => {
  const result = await run(`
    let count = 0;
    process.on('beforeExit', code => {
      console.log('before', code);
      if (++count === 1) setImmediate(() => console.log('work'));
    });
    process.on('exit', code => console.log('exit', code));
    process.exitCode = 3;
  `);
  assert.deepEqual(result, { exitCode: 3, stdout: 'before 3\nwork\nbefore 3\nexit 3\n', stderr: '' });
});

for (const invocation of ['process.exit(7)', 'setImmediate(() => process.exit(7))', 'Promise.resolve().then(() => process.exit(7))']) {
  test('process.exit abandons remaining work: ' + invocation, async () => {
    const result = await run(`
      process.on('beforeExit', () => console.log('unexpected before'));
      process.on('exit', code => console.log('exit', code));
      setTimeout(() => require('fs').writeFileSync('/unexpected','bad'), 50);
      ${invocation};
    `);
    assert.deepEqual(result, { exitCode: 7, stdout: 'exit 7\n', stderr: '' });
  });
}

test('process.exit cannot be caught to continue guest side effects', async () => {
  const result = await run(`try { process.exit(4); } catch {} require('fs').writeFileSync('/unexpected','bad');`);
  assert.deepEqual(result, { exitCode: 4, stdout: '', stderr: '' });
});

test('recurring timers and beforeExit remain bounded by the operation budget', async () => {
  for (const source of [`setInterval(() => {}, 1)`, `process.on('beforeExit', () => setImmediate(() => {}))`]) {
    const result = await run(source, { limits: { operations: 200 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /operations limit exceeded/);
  }
});

test('beforeExit drains ticks without emitting again and canceled handles cannot refresh', async () => {
  const result = await run(`
    const timeout = setTimeout(() => console.log('unexpected timer'), 1);
    clearTimeout(timeout); timeout.refresh();
    const immediate = setImmediate(() => console.log('unexpected immediate'));
    console.log(immediate.hasRef(), immediate.unref() === immediate, immediate.hasRef());
    clearImmediate(immediate);
    process.on('beforeExit', () => { console.log('before'); process.nextTick(() => console.log('tick')); });
  `);
  assert.deepEqual(result, {exitCode:0, stdout:'true true false\nbefore\ntick\n',stderr:''});
});
