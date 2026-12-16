import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand(options).execute({
    command: 'node', args: ['-e', source], fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded Node.js 22 output; reference tools are not needed when running tests.
test('console and util format common values using Node inspection', async () => {
  const result = await run(`
    const util = require('node:util');
    console.log('%s %d', 'value', 3);
    console.log({a: 1}, [1, 2]);
    console.info('plain', 2, true, null, undefined);
    console.log();
    console.warn('%s %d', 'warning', 4);
    console.error({error: true});
    console.log(util.inspect({a: [1, 'two']}));
    console.log(util.inspect(new Map([['key', new Set([1, 2])]])));
    const circular = {a: 1}; circular.self = circular;
    console.log(util.inspect(circular));
    console.log(util.inspect({a: {b: {c: 1}}}, {depth: 0}));
    console.log(util.format('%j %O', {a: 1}, {b: 2}));
    console.log(JSON.stringify([util.format('%%'), util.format()]));
    console.log(util.format('%s %i %f', 'text', '12px', '3.5px'));
    console.log(util.format('%d', 4n));
    let getters = 0;
    console.log({get secret() { getters++; return 'hidden'; }});
    console.log('getters', getters);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, [
    'value 3', '{ a: 1 } [ 1, 2 ]', 'plain 2 true null undefined', '',
    "{ a: [ 1, 'two' ] }", "Map(1) { 'key' => Set(2) { 1, 2 } }",
    '<ref *1> { a: 1, self: [Circular *1] }', '{ a: [Object] }',
    '{"a":1} { b: 2 }', '["%%",""]', 'text 12 3.5', '4n',
    '{ secret: [Getter] }', 'getters 0', '',
  ].join('\n'));
  assert.equal(result.stderr, 'warning 4\n{ error: true }\n');
});

test('deep assertions compare collections, cycles and neighboring plain values', async () => {
  const result = await run(`
    const assert = require('node:assert/strict'), loose = require('assert');
    assert.deepEqual(new Map([[{id: 1}, new Set([2, 3])]]), new Map([[{id: 1}, new Set([3, 2])]]));
    const left = new Set(), right = new Set(); left.add(left); right.add(right);
    assert.deepEqual(left, right);
    assert.deepEqual(new Set([{id: 1}, {id: 2}]), new Set([{id: 2}, {id: 1}]));
    const shared = {id: 1}; assert.deepEqual([shared, shared], [{id: 1}, {id: 1}]);
    assert.deepEqual({a: [1, 2]}, {a: [1, 2]});
    assert.deepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]));
    loose.deepEqual(new Set([1]), new Set(['1']));
    for (const [a, b] of [
      [new Map([['a', 1]]), new Map([['a', 2]])],
      [new Set([1]), new Set(['1'])],
      [new Set([{id: 1}, {id: 1}]), new Set([{id: 1}, {id: 2}])],
      [[], Array(3)], [Object.assign(/a/g, {lastIndex: 1}), /a/g],
    ]) {
      try { assert.deepEqual(a, b); console.log('accepted'); }
      catch (error) { console.log(error.code); }
    }
    console.log('equal');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ERR_ASSERTION\n'.repeat(5) + 'equal\n');
  assert.equal(result.stderr, '');
});

test('throws and rejects match errors and preserve mismatches and side effects', async () => {
  const result = await run(`
    const assert = require('node:assert/strict');
    let calls = 0;
    assert.throws(() => { calls++; throw new TypeError('bad value'); }, TypeError);
    assert.throws(() => { throw new Error('bad value'); }, /bad/);
    assert.throws(() => { throw Object.assign(new Error('bad'), {code: 'E_BAD'}); }, {code: 'E_BAD'});
    const original = new Error('original');
    for (const expected of [TypeError, () => false, /different/, {code: 'E_BAD'}]) {
      try { assert.throws(() => { throw original; }, expected); }
      catch (error) { console.log(error.code, error.actual === original); }
    }
    assert.throws(() => { throw undefined; });
    assert.throws(() => { throw original; }, error => error === original);
    try { assert.throws(() => {}); } catch (error) { console.log(error.code, error.operator); }
    (async () => {
      await assert.rejects(async () => { calls++; throw new TypeError('bad'); }, TypeError);
      await assert.rejects(Promise.reject(new Error('bad')), /bad/);
      try { await assert.rejects(Promise.resolve()); }
      catch (error) { console.log(error.code, error.operator); }
      console.log('calls', calls);
    })();
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ERR_ASSERTION true\n'.repeat(4) + 'ERR_ASSERTION throws\nERR_ASSERTION rejects\ncalls 2\n');
  assert.equal(result.stderr, '');
});

test('formatted console output still obeys the output budget', async () => {
  const result = await run(`
    try { console.log('%s', 'x'.repeat(65)); } catch {}
    console.log('must not run');
  `, { limits: { outputBytes: 64 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /output limit exceeded/);
});

test('inspection callbacks remain inside the execution budget', async () => {
  const result = await run(`
    const util = require('util');
    try { console.log({[util.inspect.custom]() { while (true) {} }}); } catch {}
    console.log('must not run');
  `, { limits: { cpuTimeMs: 100 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /active execution time limit exceeded/);
});
