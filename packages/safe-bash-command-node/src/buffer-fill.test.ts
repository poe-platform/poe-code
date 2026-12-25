// Recorded with Node 22.22.0; maintained tests never execute the native oracle.
import node22 from './fixtures/buffer-fill-node22.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import { createNodeCommand as createPublicNodeCommand } from './commands/node/index.js';
import { createNodeCommand as createPortableNodeCommand } from './commands/node/browser.js';

function probe() {
  const rows: unknown[] = [];
  const patterns = ['ab', '5', 'é😀', '', Buffer.from([1, 2, 3]), Uint8Array.from([9, 1, 2, 3, 9]).subarray(1, 4), Buffer.alloc(0), 257, -1, NaN, Infinity, undefined, null, true, {}, [], [5], 1n, Symbol('fill')];
  const cases: unknown[][] = patterns.map(value => [value, 1, 6]);
  for (const encoding of ['utf8', 'UTF-8', 'utf16le', 'ucs2', 'latin1', 'ascii', 'hex', 'base64', 'base64url', '', 'unknown', null, 42]) {
    cases.push(['abff', 1, 6, encoding], ['', 1, 6, encoding]);
  }
  cases.push(['ff', 'hex'], ['ff', 1, 'hex'], ['ff', undefined, 2, 'hex'], ['ab', 'utf8', -1, 'unknown'], ['x', 1, 'utf8', 'unknown'], ['x', -1, 6, 'unknown'], ['x', 7, 7, 'unknown']);
  for (const value of ['ab', Buffer.from([1, 2, 3]), Buffer.alloc(0), 257]) {
    for (const range of [[0, 0], [6, 2], [7, 7], [99], [undefined, -1], [-1], [0.5], [NaN], [Infinity], [2 ** 32], [Number.MAX_SAFE_INTEGER], [Number.MAX_SAFE_INTEGER + 1], [null], ['1'], [0, -1], [0, 8], [0, 0.5], [0, NaN], [0, null], [0, 'utf8']]) cases.push([value, ...range]);
  }
  cases.push(['a', 1, 6, 'hex'], ['zz', 1, 6, 'hex'], ['abz', 1, 6, 'hex'], ['!', 1, 6, 'base64'], ['zz', 0, 0, 'hex']);
  const backing = Uint8Array.from([99, 1, 2, 3, 4, 99]);
  cases.push([new DataView(backing.buffer, 1, 3), 1, 6], [new Uint16Array(backing.buffer, 2, 1), 1, 6]);
  for (const args of cases) {
    const storage = Buffer.alloc(11, 127), bytes = storage.subarray(2, 9);
    try { rows.push([Reflect.apply(bytes.fill, bytes, args) === bytes, storage.toString('hex')]); }
    catch (error) { const failure = error as Error & { code?: string }; rows.push([failure.name, failure.code ?? null, storage.toString('hex')]); }
  }
  for (const [start, end, offset] of [[0, 3, 1], [2, 5, 0], [0, 7, 0], [1, 5, 2]]) {
    const bytes = Buffer.from([1, 2, 3, 4, 5, 6, 7]);
    rows.push(bytes.fill(bytes.subarray(start, end), offset).toString('hex'));
  }
  for (const size of [0, 5]) for (const value of ['ab', '', 257, Buffer.from([1, 2]), Buffer.alloc(0)]) {
    try { rows.push(Buffer.alloc(size, value).toString('hex')); }
    catch (error) { rows.push((error as Error).name); }
  }
  for (const value of [Buffer.alloc(0), Buffer.from([1]), Symbol('fill'), 1n, 'zz']) for (const offset of [undefined, 0]) {
    const bytes = Buffer.alloc(0);
    try { rows.push(Reflect.apply(bytes.fill, bytes, [value, offset, undefined, 'hex']) === bytes); }
    catch (error) { const failure = error as Error & { code?: string }; rows.push([failure.name, failure.code ?? null]); }
  }
  return rows;
}

async function execute(command: ReturnType<typeof createNodeCommand>, source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await command.execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const profile of ['quickjs', 'safejs']) test(`Buffer.fill matches recorded Node patterns, overloads and failures in ${profile}`, async () => {
  let command = createNodeCommand();
  if (profile === 'safejs') {
    const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
    command = createPublicNodeCommand({ runtime: { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) } });
  }
  const result = await execute(command, `console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = JSON.parse(result.stdout);
  assert.equal(actual.length, node22.length);
  for (let index = 0; index < node22.length; index++) assert.deepEqual(actual[index], node22[index], `case ${index}`);
});

for (const [entry, factory] of Object.entries({ public: createPublicNodeCommand, portable: createPortableNodeCommand })) test(`Buffer.fill is available through the ${entry} entry`, async () => {
  const result = await execute(factory(), "console.log(Buffer.alloc(8).fill('ff', 1, 7, 'hex').toString('hex'));");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '00ffffffffffff00\n');
});

test('Buffer.fill repeats large guest-owned patterns without retaining the source', async () => {
  const result = await execute(createNodeCommand(), `
    const pattern = Buffer.from([1, 2, 3]), bytes = Buffer.alloc(131077, 127);
    const view = bytes.subarray(2, -2);
    console.log(view.fill(pattern) === view);
    pattern.fill(9);
    console.log(bytes[0], bytes[1], view[0], view[65535], view[65536], view[131072], bytes[131075], bytes[131076]);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true\n127 127 1 1 2 3 127 127\n');
});

test('Buffer.fill cannot suppress the encoding allocation budget', async () => {
  const result = await execute(createNodeCommand({ limits: { fileBytes: 8 } }), "try { Buffer.alloc(16).fill('123456789'); } catch {};");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /encoding limit exceeded/);
});

for (const failure of ['budget', 'abort']) test(`Buffer.fill remains interruptible and releases guest resources after ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
  const release = t.mock.method(fs, 'release');
  const reason = new Error(failure);
  let started = false, checks = 0, stdout = '', stderr = '';
  try {
    await assert.rejects(Promise.resolve(createNodeCommand().execute({
      command: 'node', args: ['-e', "require('fs').openSync('/retained', 'w'); const bytes = Buffer.alloc(262144), pattern = Buffer.from([1, 2, 3]); console.log('started'); while (true) bytes.fill(pattern);"],
      fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
      checkBudget() {
        if (!started || ++checks < 20) return;
        if (failure === 'abort') controller.abort(reason);
        else throw reason;
      },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); started = true; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    })), error => error === reason);
    assert.equal(stdout, 'started\n');
    assert.equal(stderr, '');
    assert.equal(release.mock.callCount(), 1);
    assert.equal(dispose.mock.callCount(), 1);
    const vm = dispose.mock.calls[0]!.this;
    assert.ok(vm instanceof QuickJSAsyncContext);
    assert.equal(vm.alive, false);
  } finally { controller.abort(); await fs.destroy(); }
});
