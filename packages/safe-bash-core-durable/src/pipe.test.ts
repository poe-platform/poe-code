import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPipe, readPipe, releasePipe, retainPipe, validatePipe, writePipe } from './pipe.js';

test('streaming pipe capacity bounds unread bytes rather than the lifetime of a stream', () => {
  let pipe = createPipe(4);
  const received: number[] = [];
  for (let index = 0; index < 20; index++) {
    const chunk = Uint8Array.of(index, 255 - index, 0, 10);
    assert.deepEqual(writePipe(pipe, chunk, 0), { kind: 'written', count: 4 });
    assert.deepEqual(writePipe(pipe, Uint8Array.of(99), 0), { kind: 'blocked' });
    pipe = JSON.parse(JSON.stringify(pipe)); validatePipe(pipe, 4);
    const read = readPipe(pipe, 4); assert.equal(read.kind, 'read');
    received.push(...read.bytes);
    pipe = JSON.parse(JSON.stringify(pipe)); validatePipe(pipe, 4);
    assert.deepEqual(readPipe(pipe, 4), { kind: 'blocked' });
  }
  assert.equal(received.length, 80); assert.equal(received[0], 0); assert.equal(received.at(-1), 10);
  releasePipe(pipe, 'write');
  assert.deepEqual(readPipe(pipe, 4), { kind: 'eof' });
});

test('small writes stay atomic and large writes retain their progress through backpressure', () => {
  let pipe = createPipe(4);
  assert.deepEqual(writePipe(pipe, Uint8Array.of(1, 2, 3), 0), { kind: 'written', count: 3 });
  assert.deepEqual(writePipe(pipe, Uint8Array.of(4, 5), 0), { kind: 'blocked' });
  assert.deepEqual(readPipe(pipe, 1), { kind: 'read', bytes: Uint8Array.of(1) });
  assert.deepEqual(writePipe(pipe, Uint8Array.of(4, 5), 0), { kind: 'written', count: 2 });
  assert.deepEqual(readPipe(pipe, 4), { kind: 'read', bytes: Uint8Array.of(2, 3, 4, 5) });
  const incoming = Uint8Array.of(6, 7, 8, 9, 10, 11);
  let offset = 0;
  const first = writePipe(pipe, incoming, offset); assert.equal(first.kind, 'written'); offset += first.count;
  assert.equal(offset, 4);
  assert.deepEqual(readPipe(pipe, 1), { kind: 'read', bytes: Uint8Array.of(6) });
  pipe = JSON.parse(JSON.stringify(pipe)); validatePipe(pipe, 4);
  const second = writePipe(pipe, incoming, offset); assert.equal(second.kind, 'written'); offset += second.count;
  assert.equal(offset, 5);
  assert.deepEqual(readPipe(pipe, 4), { kind: 'read', bytes: Uint8Array.of(7, 8, 9, 10) });
  assert.deepEqual(writePipe(pipe, incoming, offset), { kind: 'written', count: 1 });
  releasePipe(pipe, 'write');
  assert.deepEqual(readPipe(pipe, 4), { kind: 'read', bytes: Uint8Array.of(11) });
  assert.deepEqual(readPipe(pipe, 4), { kind: 'eof' });
});

test('only the final writer causes EOF and the final reader causes broken pipe', () => {
  let pipe = createPipe(4);
  retainPipe(pipe, 'read'); retainPipe(pipe, 'write');
  releasePipe(pipe, 'write'); assert.deepEqual(readPipe(pipe, 4), { kind: 'blocked' });
  releasePipe(pipe, 'read');
  assert.deepEqual(writePipe(pipe, Uint8Array.of(1, 2), 0), { kind: 'written', count: 2 });
  pipe = JSON.parse(JSON.stringify(pipe)); validatePipe(pipe, 4);
  releasePipe(pipe, 'read');
  assert.deepEqual(pipe.bytes, [1, 2]);
  validatePipe(JSON.parse(JSON.stringify(pipe)), 4);
  assert.deepEqual(writePipe(pipe, Uint8Array.of(3), 0), { kind: 'broken' });
  assert.deepEqual(writePipe(pipe, new Uint8Array(), 0), { kind: 'written', count: 0 });
  assert.throws(() => retainPipe(pipe, 'read'), /closed/i);
  assert.throws(() => releasePipe(pipe, 'read'), /closed/i);
  releasePipe(pipe, 'write');
  assert.equal(pipe.bytes.length, 0);
  assert.throws(() => releasePipe(pipe, 'write'), /closed/i);
});

test('pipe checkpoints reject invalid cursors, bytes, endpoints and raised capacity before mutation', () => {
  const pipe = createPipe(4); writePipe(pipe, Uint8Array.of(1, 2), 0);
  for (const invalid of [
    null, {}, { ...pipe, capacity: 5 }, { ...pipe, capacity: 0 }, { ...pipe, capacity: 1.5 },
    { ...pipe, position: -1 }, { ...pipe, position: 2 }, { ...pipe, position: 0.5 },
    { ...pipe, bytes: [256] }, { ...pipe, bytes: [1.5] }, { ...pipe, bytes: [1, 2, 3, 4, 5] },
    { ...pipe, readers: -1 }, { ...pipe, writers: 1.5 }, { ...pipe, readers: 0, writers: 0 },
  ]) assert.throws(() => validatePipe(invalid, 4), /pipe/i);
  assert.throws(() => createPipe(0), /capacity/i);
  assert.throws(() => createPipe(Infinity), /capacity/i);
  assert.throws(() => readPipe(pipe, -1), /size/i);
  assert.throws(() => writePipe(pipe, Uint8Array.of(3), 2), /offset/i);
  assert.deepEqual(pipe.bytes, [1, 2]);
});
