import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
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
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const expression of ['bytes.toString()', 'new TextDecoder().decode(bytes)']) {
  test(`${expression} transfers exact view bytes without numeric JSON`, async t => {
    const getArrayBuffer = QuickJSAsyncContext.prototype.getArrayBuffer;
    const lengths: number[] = [];
    const views: ReturnType<typeof getArrayBuffer>[] = [];
    t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer', function(this: QuickJSAsyncContext, ...args: Parameters<typeof getArrayBuffer>) {
      const view = getArrayBuffer.apply(this, args);
      lengths.push(view.value.length); views.push(view);
      return view;
    });
    const result = await run(`
      const storage = Buffer.alloc(65540, 255);
      storage.fill(97, 1, 65538);
      const bytes = storage.subarray(1, 65538);
      const stringify = JSON.stringify, from = Array.from;
      Array.from = () => { throw new Error('numeric expansion'); };
      JSON.stringify = function(value) {
        const text = stringify(value);
        if (text.length > 1024) throw new Error('numeric JSON');
        return text;
      };
      const text = ${expression};
      Array.from = from; JSON.stringify = stringify;
      console.log(text.length, text[0], text[text.length - 1]);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '65537 a a\n');
    assert.deepEqual(lengths, [65537]);
    assert.ok(views.every(view => !view.alive));
  });
}

test('decode transfers preserve multibyte boundaries, empty flushes and detached-view errors', async () => {
  const result = await run(`
    const bytes = Buffer.from([255, 65, 240, 159, 152, 128, 66, 255]);
    console.log(bytes.toString('utf8', 1, 7), bytes.toString('hex', 2, 6));
    console.log(bytes.toString('utf8', 2, 4));
    const decoder = new TextDecoder('utf8', { fatal: true });
    console.log(decoder.decode(new DataView(bytes.buffer, 1, 3), { stream: true }));
    console.log(decoder.decode(bytes.subarray(4, 7)));
    console.log(decoder.decode(new ArrayBuffer(0)).length, Buffer.alloc(0).toString().length);
    decoder.decode(new Uint8Array([240, 159]), { stream: true });
    try { decoder.decode(); } catch (error) { console.log(error.name); }
    console.log(decoder.decode(new Uint8Array([67])));
    const detached = Buffer.alloc(3), dataView = new DataView(detached.buffer);
    detached.buffer.transfer();
    for (const action of [() => detached.toString(), () => decoder.decode(detached), () => decoder.decode(dataView), () => decoder.decode(detached.buffer)]) {
      try { action(); throw Error('accepted detached bytes'); }
      catch (error) { if (!(error instanceof TypeError)) throw error; }
    }
    console.log('detached');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'A😀B f09f9880\n�\nA\n😀B\n0 0\nTypeError\nC\ndetached\n');
});

test('decoder errors release transfer storage before any VM allocation', async t => {
  const getArrayBuffer = QuickJSAsyncContext.prototype.getArrayBuffer;
  const newString = QuickJSAsyncContext.prototype.newString;
  const views: ReturnType<typeof getArrayBuffer>[] = [];
  t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer', function(this: QuickJSAsyncContext, ...args: Parameters<typeof getArrayBuffer>) {
    const view = getArrayBuffer.apply(this, args); views.push(view); return view;
  });
  t.mock.method(QuickJSAsyncContext.prototype, 'newString', function(this: QuickJSAsyncContext, ...args: Parameters<typeof newString>) {
    assert.ok(views.every(view => !view.alive), 'release the WASM copy before VM reentry');
    return newString.apply(this, args);
  });
  const result = await run(`
    for (const action of [
      () => Buffer.from([65]).toString('invalid'),
      () => new TextDecoder('utf8', {fatal:true}).decode(new Uint8Array([255])),
      () => Buffer.from([65]).toString(),
    ]) { try { console.log(action()); } catch (error) { console.log(error.name); } }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'TypeError\nTypeError\nA\n');
  assert.equal(views.length, 3);
  assert.ok(views.every(view => !view.alive));
});

for (const expression of ['bytes.toString()', 'new TextDecoder().decode(bytes)']) {
  test(`${expression} admits length independently of JSON before copying`, async t => {
    const copy = t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer');
    const result = await run(`
      const bytes = Buffer.alloc(65), decoder = new TextDecoder();
      JSON.stringify = () => '[]';
      try { ${expression.replace('new TextDecoder()', 'decoder')}; } catch {}
      console.log('escaped');
    `, { limits: { fileBytes: 64 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /encoding limit exceeded/);
    assert.equal(copy.mock.callCount(), 0);
  });
}

for (const count of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1, 2]) {
  test(`decode rejects invalid or mismatched bridge length ${count}`, async t => {
    const getNumber = QuickJSAsyncContext.prototype.getNumber;
    const getArrayBuffer = QuickJSAsyncContext.prototype.getArrayBuffer;
    const views: ReturnType<typeof getArrayBuffer>[] = [];
    t.mock.method(QuickJSAsyncContext.prototype, 'getNumber', function(this: QuickJSAsyncContext, ...args: Parameters<typeof getNumber>) {
      const value = getNumber.apply(this, args);
      return value === 3 ? count : value;
    });
    t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer', function(this: QuickJSAsyncContext, ...args: Parameters<typeof getArrayBuffer>) {
      const view = getArrayBuffer.apply(this, args); views.push(view); return view;
    });
    const result = await run('Buffer.alloc(3).toString()');
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Invalid decode length/);
    assert.equal(views.length, count === 2 ? 1 : 0);
    assert.ok(views.every(view => !view.alive));
  });
}

test('retained decoded strings remain charged to guest memory', async () => {
  const result = await run(`
    const bytes = Buffer.alloc(1024 * 1024, 97), retained = [];
    try { for (let i = 0; i < 24; i++) retained.push(bytes.toString()); } catch {}
    console.log('escaped');
  `, { limits: { memoryBytes: 16 * 1024 * 1024 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /out of memory/i);
});

for (const outcome of ['budget', 'abort'] as const) {
  test(`decode ${outcome} releases the transfer and VM without guest continuation`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(outcome);
    const getArrayBuffer = QuickJSAsyncContext.prototype.getArrayBuffer;
    const views: ReturnType<typeof getArrayBuffer>[] = [];
    let stop = false, stdout = '', stderr = '';
    const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
    t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer', function(this: QuickJSAsyncContext, ...args: Parameters<typeof getArrayBuffer>) {
      const view = getArrayBuffer.apply(this, args); views.push(view);
      stop = true;
      if (outcome === 'abort') controller.abort(reason);
      return view;
    });
    try {
      await assert.rejects(async () => createNodeCommand().execute({
        command: 'node', args: ['-e', `try { Buffer.alloc(3).toString(); } catch {} console.log('escaped');`],
        fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
        ...{ checkBudget() { if (stop && outcome === 'budget') throw reason; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }), error => error === reason);
      assert.equal(views.length, 1);
      assert.ok(views.every(view => !view.alive));
      assert.equal(dispose.mock.callCount(), 1);
      assert.equal(stdout, ''); assert.equal(stderr, '');
    } finally { await fs.destroy(); }
  });
}

for (const [expression, operations] of [['Buffer.alloc(65).toString()', 3], ['new TextDecoder().decode(Buffer.alloc(65))', 4]] as const) {
  test(`${expression} preserves byte and operation limit boundaries`, async () => {
    const allowed = await run(expression, { limits: { fileBytes: 65, operations } });
    assert.equal(allowed.exitCode, 0, allowed.stderr);
    const denied = await run(`try { ${expression}; } catch {} console.log('escaped');`, { limits: { fileBytes: 65, operations: operations - 1 } });
    assert.equal(denied.exitCode, 1);
    assert.equal(denied.stdout, '');
    assert.match(denied.stderr, /operations limit exceeded/);
  });
}
