import assert from 'node:assert/strict';
import test from 'node:test';
import { multipart } from './providers/shared.js';

const boundary = 'safe-bash-llm-boundary';
const file = { field: 'image[]', mimeType: 'image/png', bytes: Uint8Array.of(0, 255) };
const cases: [string, Record<string, unknown>, typeof file[], number][] = [
  ['one-character payload', { prompt: 'x' }, [], 8],
  ['tiny file', {}, [file], 8],
  ['long field name', { ['x'.repeat(128)]: 'x' }, [], 128],
  ['long MIME header', {}, [{ ...file, mimeType: 'image/' + 'x'.repeat(128) }], 128],
  ['long file field', {}, [{ ...file, field: 'x'.repeat(128) }], 128],
  ['aggregate fields', { prompt: 'x', model: 'y' }, [], 150],
  ['final delimiter', { prompt: 'x' }, [], 104],
];
for (const [name, options, files, limit] of cases) {
  test(`multipart rejects ${name} before encoding or copying`, t => {
    const encode = t.mock.method(TextEncoder.prototype, 'encode');
    const copy = t.mock.method(Uint8Array, 'from');
    assert.throws(() => multipart(options, files, limit), /Provider request byte limit exceeded/);
    assert.equal(encode.mock.callCount(), 0);
    assert.equal(copy.mock.callCount(), 0);
  });
}

test('multipart admits exact UTF-8 wire bytes including all framing', async () => {
  const value = 'é☃🙂\ud800x\udc00';
  const expected = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n${value}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="attachment-0"\r\nContent-Type: image/png\r\n\r\n`),
    file.bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  assert.throws(() => multipart({ prompt: value }, [file], expected.length - 1), /request byte limit/);
  for (const limit of [expected.length, Infinity]) {
    const request = multipart({ prompt: value }, [file], limit);
    const chunks: Uint8Array[] = [];
    for await (const chunk of request.body) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), expected);
    assert.deepEqual(request.headers, [['content-type', `multipart/form-data; boundary=${boundary}`]]);
  }
});

test('multipart counts collision-expanded boundaries before encoding', async t => {
  const files = [{ ...file, bytes: new TextEncoder().encode(boundary + 'x') }];
  const options = { prompt: boundary };
  const request = multipart(options, files, Infinity);
  const chunks: Uint8Array[] = [];
  for await (const chunk of request.body) chunks.push(chunk);
  const expected = Buffer.concat(chunks);
  assert.deepEqual(request.headers, [['content-type', `multipart/form-data; boundary=${boundary}xx`]]);
  const encode = t.mock.method(TextEncoder.prototype, 'encode');
  const copy = t.mock.method(Uint8Array, 'from');
  assert.throws(() => multipart(options, files, expected.length - 1), /request byte limit/);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(copy.mock.callCount(), 0);
  const admitted: Uint8Array[] = [];
  for await (const chunk of multipart(options, files, expected.length).body) admitted.push(chunk);
  assert.deepEqual(Buffer.concat(admitted), expected);
});

test('empty multipart counts its closing delimiter', async () => {
  const expected = `--${boundary}--\r\n`;
  assert.throws(() => multipart({}, [], expected.length - 1), /request byte limit/);
  const chunks: Uint8Array[] = [];
  for await (const chunk of multipart({}, [], expected.length).body) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), expected);
});

test('multipart stops before converting later values when framing exceeds the budget', () => {
  let reads = 0;
  const options = { get prompt() { reads++; return 'x'; } };
  assert.throws(() => multipart(options, [], 8), /request byte limit/);
  assert.equal(reads, 0);
});

test('admitted multipart allocates only its wire size and owns file bytes', async t => {
  const files = Array.from({ length: 11 }, () => ({ ...file, bytes: Uint8Array.of(0, 255) }));
  const expected: Uint8Array[] = [];
  for await (const chunk of multipart({ prompt: 'x' }, files, Infinity).body) expected.push(chunk);
  const wire = Buffer.concat(expected);
  const encode = TextEncoder.prototype.encode;
  const copy = Uint8Array.from;
  let allocated = 0;
  t.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
    const bytes = encode.call(this, input);
    allocated += bytes.length;
    return bytes;
  });
  t.mock.method(Uint8Array, 'from', (input: Uint8Array) => {
    const bytes = copy.call(Uint8Array, input);
    allocated += bytes.length;
    return bytes;
  });
  const request = multipart({ prompt: 'x' }, files, wire.length);
  for (const item of files) item.bytes.fill(99);
  const chunks: Uint8Array[] = [];
  for await (const chunk of request.body) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), wire);
  assert.equal(allocated, wire.length);
});
