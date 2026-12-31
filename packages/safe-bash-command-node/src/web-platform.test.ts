import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function evaluate(source: string) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', source], fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return stdout;
}

test('base64 web APIs preserve binary strings and reject invalid input', async () => {
  assert.equal(await evaluate(`
    const binary = String.fromCharCode(...Array.from({length:256}, (_, i) => i));
    console.log(atob(btoa(binary)) === binary, atob(' Y Q \\n') === 'a', btoa('') === '');
    for (const input of ['A', 'AA===', '?', 'é']) {
      try { atob(input); console.log('accepted'); } catch (e) { console.log(e.name); }
    }
    try { btoa('日本'); } catch (e) { console.log(e.name); }
  `), 'true true true\n' + 'InvalidCharacterError\n'.repeat(5));
});

test('Blob snapshots byte views and supports slicing, text, and streams', async () => {
  assert.equal(await evaluate(`
    (async () => {
      const bytes = new Uint8Array([99, 65, 66, 99]);
      const blob = new Blob([bytes.subarray(1, 3), '日'], { type: 'TEXT/PLAIN' });
      bytes.fill(0);
      console.log(blob.size, blob.type, await blob.text());
      console.log(await blob.slice(0, 2).text());
      const reader = blob.stream().getReader();
      const chunks = [];
      while (true) { const { value, done } = await reader.read(); if (done) break; chunks.push(value); }
      console.log(Buffer.concat(chunks).toString());
    })()
  `), '5 text/plain AB日\nAB\nAB日\n');
});

test('Blob native endings normalize each string part and preserve binary parts', async () => {
  const cases = [
    { parts: "['A\\r\\nB\\rC\\nD']", transparent: 'A\r\nB\rC\nD', native: 'A\nB\nC\nD' },
    { parts: "['A\\r', '\\nB']", transparent: 'A\r\nB', native: 'A\n\nB' },
    { parts: "['é🙂\\r\\n', '\\ud800\\r', '\\udc00']", transparent: 'é🙂\r\n�\r�', native: 'é🙂\n�\n�' },
    {
      parts: "['a\\r', new Uint8Array([13, 10]), '\\n', new DataView(new Uint8Array([99, 13, 10, 99]).buffer, 1, 2), Buffer.from('b\\r\\n'), new Blob(['c\\r\\nd']), new Uint8Array([13, 10]).buffer, 'e\\r\\nf']",
      transparent: 'a\r\r\n\n\r\nb\r\nc\r\nd\r\ne\r\nf',
      native: 'a\n\r\n\n\r\nb\r\nc\r\nd\r\ne\nf',
    },
  ];
  for (const { parts, transparent, native } of cases) {
    for (const endings of [undefined, 'transparent', 'native']) {
      const expected = endings === 'native' ? native : transparent;
      const bytes = [...new TextEncoder().encode(expected)];
      assert.deepEqual(JSON.parse(await evaluate(`
        (async () => {
          const blob = new (require('node:buffer').Blob)(${parts}, { endings: ${JSON.stringify(endings)} });
          const stream = [];
          for await (const chunk of blob.stream()) stream.push(...chunk);
          console.log(JSON.stringify({ size: blob.size, text: await blob.text(),
            arrayBuffer: [...new Uint8Array(await blob.arrayBuffer())], bytes: [...await blob.bytes()], stream }));
        })()
      `)), { size: bytes.length, text: expected, arrayBuffer: bytes, bytes, stream: bytes });
    }
  }
});

test('Blob rejects unsupported ending modes before processing parts', async () => {
  assert.equal(await evaluate(`
    for (const endings of ['other', '', 'Native', null, false, 1, {}, ['other']]) {
      try {
        new Blob([{ toString() { throw new Error('processed part'); } }], { endings });
        console.log('accepted');
      } catch (error) { console.log(error instanceof TypeError, error.code); }
    }
  `), 'true ERR_INVALID_ARG_VALUE\n'.repeat(8));
});

test('Blob converts ending options to strings and reads the option once', async () => {
  assert.equal(await evaluate(String.raw`
    (async () => {
      let reads = 0;
      const blob = new Blob(['A\r\nB'], { get endings() { reads++; return { toString() { return 'native'; } }; } });
      console.log(reads, JSON.stringify(await blob.text()));
      console.log(JSON.stringify(await new Blob(['A\r\nB'], { endings: ['native'] }).text()));
      try { new Blob([], { endings: Symbol('native') }); }
      catch (error) { console.log(error instanceof TypeError, error.code); }
      try { new Blob([], { endings: 'other' }); }
      catch (error) { console.log(error.name, error.code, error.message); }
    })()
  `), '1 "A\\nB"\n"A\\nB"\ntrue undefined\nTypeError ERR_INVALID_ARG_VALUE The property \'options.endings\' is invalid. Received \'other\'\n');
});

test('Blob media types default only undefined and normalize printable ASCII', async () => {
  assert.equal(await evaluate(`
    const options = [{}, { type: undefined }, { type: null }, { type: 23 },
      { type: 'TEXT/PLAIN' }, { type: 'text/é' }, { type: 'text/plain\\n' }];
    console.log(JSON.stringify(options.map(option => new Blob(['abc'], option).type)));
    let reads = 0;
    const blob = new Blob(['abc'], { get type() { reads++; return null; } });
    console.log(blob.type, blob.size, reads);
    console.log(JSON.stringify(new Blob(['abc']).type));
  `), '["","","null","23","text/plain","",""]\nnull 3 1\n""\n');
});

test('structuredClone preserves graph identity and transfers byte buffers atomically', async () => {
  assert.equal(await evaluate(`
    const bytes = new Uint8Array([1, 128, 255]);
    const original = { bytes, view: new DataView(bytes.buffer), map: new Map([['key', bytes]]) };
    original.self = original;
    const copy = structuredClone(original, { transfer: [bytes.buffer] });
    console.log(bytes.byteLength, copy.bytes.join(','), copy.bytes.buffer === copy.view.buffer, copy.map.get('key') === copy.bytes, copy.self === copy);
    const retained = new ArrayBuffer(4);
    try { structuredClone({ buffer: retained, bad: () => {} }, { transfer: [retained] }); }
    catch (error) { console.log(error.name, retained.byteLength); }
  `), '0 1,128,255 true true true\nDataCloneError 4\n');
});

test('AbortController dispatches once, retains its reason, and rejects aborted work', async () => {
  assert.equal(await evaluate(`
    const controller = new AbortController();
    const reason = new Error('cancel document');
    controller.signal.addEventListener('abort', event => console.log(event.type, controller.signal.aborted), { once: true });
    controller.abort(reason);
    controller.abort(new Error('later'));
    console.log(controller.signal.reason === reason);
    try { controller.signal.throwIfAborted(); } catch (error) { console.log(error === reason); }
  `), 'abort true\ntrue\ntrue\n');
});

test('onabort assignment and replacement retain their initial listener position', async () => {
  // Recorded Node/Bun ordering; clearing and reassigning differs between hosts.
  const expected = ['PABC', 'APBC', 'ABPC', 'ABCP'];
  for (const replace of [false, true]) {
    assert.deepEqual(JSON.parse(await evaluate(`
      const orders = [];
      for (let position = 0; position <= 3; position++) {
        const controller = new AbortController(), signal = controller.signal, order = [];
        const property = () => order.push('P');
        for (let index = 0; index <= 3; index++) {
          if (index === position) signal.onabort = ${replace} ? () => order.push('old') : property;
          if (index < 3) signal.addEventListener('abort', () => order.push('ABC'[index]));
        }
        if (${replace}) signal.onabort = property;
        controller.abort();
        orders.push(order.join(''));
      }
      console.log(JSON.stringify(orders));
    `)), expected);
  }
});

test('ordered onabort dispatch preserves receivers, reasons, removals, and idempotence', async () => {
  assert.equal(await evaluate(`
    const assert = require('node:assert/strict');
    for (const reason of [new Error('stop'), { stop: true }, null, 'stop']) {
      const controller = new AbortController(), signal = controller.signal, order = [];
      const removed = () => order.push('removed');
      function property(event) {
        assert.equal(this, signal);
        assert.equal(event.target, signal);
        assert.equal(event.type, 'abort');
        assert.equal(signal.aborted, true);
        assert.equal(signal.reason, reason);
        assert.throws(() => signal.throwIfAborted(), error => error === reason);
        order.push('P');
        signal.removeEventListener('abort', removed);
        controller.abort('recursive');
      }
      signal.addEventListener('abort', () => {
        order.push('A');
        signal.onabort = property;
      }, { once: true });
      signal.onabort = () => order.push('old');
      signal.addEventListener('abort', removed, { once: true });
      const object = { handleEvent(event) { assert.equal(this, object); order.push('B'); } };
      signal.addEventListener('abort', object);
      signal.addEventListener('abort', object);
      signal.addEventListener('abort', property, { once: true });
      controller.abort(reason);
      assert.deepEqual(order, ['A', 'P', 'B', 'P']);
      controller.abort('later');
      assert.equal(signal.reason, reason);
      assert.equal(signal.onabort, property);
      console.log(order.join(''));
    }
  `), 'APBP\n'.repeat(4));
});

test('Blob byte streams finish BYOB reads, including an empty body', async () => {
  assert.equal(await evaluate(`
    (async () => {
      for (const blob of [new Blob(), new Blob(['abc'])]) {
        const reader = blob.stream().getReader({ mode: 'byob' });
        const parts = [];
        while (true) {
          const { value, done } = await reader.read(new Uint8Array(2));
          if (value) parts.push(value);
          if (done) break;
        }
        console.log('body:' + Buffer.concat(parts).toString());
      }
    })()
  `), 'body:\nbody:abc\n');
});

test('abort dispatch follows Node listener mutation order and skips removed listeners', async () => {
  assert.equal(await evaluate(`
    const controller = new AbortController();
    const removed = () => console.log('removed');
    controller.signal.addEventListener('abort', () => {
      console.log('first');
      controller.signal.addEventListener('abort', () => console.log('late'));
      controller.signal.removeEventListener('abort', removed);
    });
    controller.signal.addEventListener('abort', removed);
    controller.abort();
    console.log(controller.signal.reason.name);
  `), 'first\nlate\nAbortError\n');
});
