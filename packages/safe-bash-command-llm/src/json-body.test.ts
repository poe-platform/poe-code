import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { jsonBody, providerLimits } from './providers/shared.js';

for (const [prompt, limit] of [['x'.repeat(32), 8], ['x'.repeat(32), 20], ['é'.repeat(16), 30], ['\u0000'.repeat(8), 30], ['🙂'.repeat(8), 32]] as const) {
  test(`JSON request admission precedes full serialization and encoding: ${JSON.stringify(prompt)}`, t => {
    const fullLength = JSON.stringify({ prompt }).length;
    const stringify = JSON.stringify;
    const encode = TextEncoder.prototype.encode;
    let largestString = 0, largestBuffer = 0;
    t.mock.method(JSON, 'stringify', (...args: Parameters<typeof JSON.stringify>) => {
      const result = stringify(...args);
      largestString = Math.max(largestString, result?.length ?? 0);
      return result;
    });
    t.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
      const result = encode.call(this, input);
      largestBuffer = Math.max(largestBuffer, result.length);
      return result;
    });
    assert.throws(() => jsonBody({ prompt }, limit), { message: 'Provider request byte limit exceeded' });
    assert.ok(largestString < fullLength, "allocated the complete JSON body");
    assert.ok(largestString <= limit, `allocated ${largestString} characters for a ${limit}-byte request limit`);
    assert.ok(largestBuffer <= limit, `allocated ${largestBuffer} bytes for a ${limit}-byte request limit`);
  });
}

test('JSON request admission stops before reading the rest of an oversized body', () => {
  let reads = 0;
  const value = { prompt: 'x'.repeat(32), get later() { reads++; return 'unneeded'; } };
  assert.throws(() => jsonBody(value, 8), /Provider request byte limit exceeded/);
  assert.equal(reads, 0);
});

test('JSON request bytes preserve native escaping, omissions, shared values and exact limits', async () => {
  const shared = { '"☃': [1, null, true, false, undefined, NaN, Infinity, -0] };
  const values = [
    {}, [], null, true, false, 1.23e100,
    { prompt: Array.from({ length: 32 }, (_, index) => String.fromCharCode(index)).join('') + '"\\é☃🙂\ud800\udc00\ud800x\udc00' },
    { nested: [shared, shared], omitted: undefined, symbol: Symbol(), method() {}, empty: {}, array: [undefined, Symbol(), () => {}] },
    { date: new Date(0), transformed: { toJSON(key: string) { return key; } }, boxed: [Object('é'), Object(3), Object(false)] },
  ];
  for (const value of values) {
    const expected = new TextEncoder().encode(JSON.stringify(value));
    assert.throws(() => jsonBody(value, expected.length - 1), /Provider request byte limit exceeded/);
    for (const limit of [expected.length, Infinity, providerLimits().maxRequestBytes]) {
      const { body, headers } = jsonBody(value, limit);
      const chunks: Uint8Array[] = [];
      for await (const chunk of body) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), Buffer.from(expected));
      assert.deepEqual(headers, [['content-type', 'application/json']]);
    }
  }
});

test('JSON request admission invokes getters and toJSON once', async () => {
  let reads = 0, hooks = 0;
  const value = { get prompt() { reads++; return { toJSON() { hooks++; return 'é'; } }; } };
  const { body } = jsonBody(value, 15);
  for await (const chunk of body) assert.equal(new TextDecoder().decode(chunk), '{"prompt":"é"}');
  assert.equal(reads, 1);
  assert.equal(hooks, 1);
});

test('JSON request admission covers cross-realm boxed strings before encoding', t => {
  const value: unknown = runInNewContext("Object('é'.repeat(16))");
  const encode = t.mock.method(TextEncoder.prototype, 'encode');
  assert.throws(() => jsonBody({ prompt: value }, 30), /Provider request byte limit exceeded/);
  assert.equal(encode.mock.callCount(), 0);
});

test('JSON requests retain native boxed coercion and invalid-root errors', async () => {
  const number = Object(3);
  number[Symbol.toPrimitive] = () => 7;
  const string = Object('original');
  string[Symbol.toPrimitive] = () => 'é';
  const boolean = Object(false);
  boolean.valueOf = () => true;
  for (const value of [number, string, boolean, Object.create(String.prototype), runInNewContext("[Object('é'), Object(3), Object(false)]")]) {
    const expected = JSON.stringify(value);
    const bytes = new TextEncoder().encode(expected).length;
    assert.throws(() => jsonBody(value, bytes - 1), /Provider request byte limit exceeded/);
    for await (const chunk of jsonBody(value, bytes).body) assert.equal(new TextDecoder().decode(chunk), expected);
  }
  for (const value of [undefined, Symbol(), () => {}, 1n, Object(1n)]) {
    for (const limit of [100, Infinity]) assert.throws(() => jsonBody(value, limit), TypeError);
  }
});
