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
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    return stdout;
  } finally { await fs.destroy(); }
}

for (const method of ['on', 'once', 'prependListener', 'prependOnceListener']) {
  test(`listenerCount filters duplicate ${method} callbacks through removal and emission`, async () => {
    const output = await run(`
      const E = require('node:events'), assert = require('assert/strict');
      for (const event of ['ready', Symbol('ready'), 'error']) {
        const rows = [];
        for (const copies of [0, 1, 3]) {
          const e = new E(), a = () => {}, b = () => {}, absent = () => {}, bound = a.bind(null);
          const counts = () => [e.listenerCount(event), e.listenerCount(event, undefined),
            e.listenerCount(event, a), e.listenerCount(event, b),
            e.listenerCount(event, absent), e.listenerCount(event, bound)];
          assert.deepEqual(counts(), [0, 0, 0, 0, 0, 0]);
          for (let i = 0; i < copies; i++) e.${method}(event, a);
          e.${method}(event, b); e.${method}(event, b);
          rows.push(counts());
          e.removeListener(event, a); rows.push(counts());
          e.emit(event); rows.push(counts());
          e.removeAllListeners(event); rows.push(counts());
        }
        console.log(JSON.stringify(rows));
      }
    `);
    const cleared = [0, 0, 0, 0, 0, 0];
    const remaining = [2, 2, 0, 2, 0, 0];
    const duplicates = [4, 4, 2, 2, 0, 0];
    const once = method === 'once' || method === 'prependOnceListener';
    const expected = JSON.stringify([
      remaining, remaining, once ? cleared : remaining, cleared,
      [3, 3, 1, 2, 0, 0], remaining, once ? cleared : remaining, cleared,
      [5, 5, 3, 2, 0, 0], duplicates, once ? cleared : duplicates, cleared,
    ]) + '\n';
    assert.equal(output, expected.repeat(3));
  });
}

test('listenerCount recognizes exact callbacks and once wrappers without invoking them', async () => {
  const output = await run(`
    const E = require('events'), e = new E(), a = () => {}, absent = () => {};
    e.on('ready', a);
    console.log(e.listenerCount('ready', a), e.listenerCount('ready', absent), e.listenerCount('ready', a.bind(null)));
    e.removeAllListeners(); e.once('ready', a);
    const first = e.rawListeners('ready')[0];
    console.log(e.listenerCount('ready', a), e.listenerCount('ready', first), e.listenerCount('ready', absent));
    e.prependOnceListener('ready', a); e.on('ready', a);
    const second = e.rawListeners('ready')[0];
    const counts = () => console.log(e.listenerCount('ready', a), e.listenerCount('ready', first), e.listenerCount('ready', second));
    counts(); e.removeListener('ready', second); counts(); e.emit('ready'); counts();
    e.removeAllListeners(); counts();
  `);
  assert.equal(output, '1 0 0\n1 1 0\n3 1 1\n2 1 0\n1 0 0\n0 0 0\n');
});

test('shared emitters retain prepend order and reentrant emission while counting listeners', async () => {
  const output = await run(`
    const E = require('node:events'), { PassThrough } = require('node:stream');
    for (const e of [new E(), process, new PassThrough()]) {
      const event = Symbol('ready'), rows = [];
      const last = () => rows.push(['last', e.listenerCount(event, last)]);
      const first = () => {
        rows.push(['first', e.listenerCount(event, first), e.listenerCount(event, last)]);
        e.removeListener(event, last); e.emit(event);
      };
      const middle = () => rows.push(['middle', e.listenerCount(event, first), e.listenerCount(event, last)]);
      e.on(event, last); e.prependListener(event, middle); e.prependOnceListener(event, first);
      e.emit(event);
      e.removeAllListeners(event);
      rows.push(['cleared', e.listenerCount(event), e.listenerCount(event, middle)]);
      console.log(JSON.stringify(rows));
    }
  `);
  assert.equal(output, (JSON.stringify([
    ['first', 0, 1], ['middle', 0, 0], ['middle', 0, 0], ['last', 0], ['cleared', 0, 0],
  ]) + '\n').repeat(3));
});
