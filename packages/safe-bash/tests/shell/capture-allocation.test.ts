import assert from "node:assert/strict";
import test from "node:test";
import { Capture } from "../../src/shell/runtime.js";

for (const length of [8192, 16383, 16384, 16385, 65536, 262144]) {
  test(`single-write capture bounds allocations for ${length} bytes`, context => {
    const producer = new Uint8Array(length).fill(65);
    const capture = new Capture();
    let allocated = 0;
    const constructor = context.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (typeof args[0] === "number") allocated += args[0];
        return Reflect.construct(target, args);
      },
    }));
    capture.writeRawSync(producer);
    const extracted = capture.takeBytes();
    constructor.mock.restore();

    assert.ok(allocated <= length * 1.25, `${allocated} allocated for ${length} output bytes`);
    assert.ok(extracted.buffer.byteLength <= length * 1.25);
    assert.deepEqual(extracted, producer);
    producer.fill(90);
    capture.writeRawSync(producer);
    const next = capture.takeBytes();
    assert.ok(extracted.every(byte => byte === 65));
    extracted.fill(88);
    assert.ok(producer.every(byte => byte === 90));
    assert.ok(next.every(byte => byte === 90));
    assert.equal(capture.length, 0);
    assert.deepEqual(capture.chunks, []);
  });
}

for (const length of [16384, 65536]) {
  test(`capture coalesces repeated ${length}-byte writes with linear copying`, context => {
    const producer = new Uint8Array(length);
    const capture = new Capture();
    const expected = new Uint8Array(length * 64);
    const set = context.mock.method(Uint8Array.prototype, "set");
    for (let index = 0; index < 64; index++) {
      producer.fill(index);
      expected.fill(index, index * length, (index + 1) * length);
      capture.writeRawSync(producer);
    }
    producer.fill(255);
    assert.ok(capture.chunks.length <= 18, `${capture.chunks.length} chunks for 64 writes`);
    const extracted = capture.takeBytes();
    const copied = set.mock.calls.reduce((total, call) => total + call.arguments[0].length, 0);
    set.mock.restore();
    assert.ok(copied <= expected.byteLength * 2);
    assert.deepEqual(extracted, expected);
  });
}
