import assert from "node:assert/strict";
import test from "node:test";
import { Capture } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";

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

for (const length of [3, 2047, 2048, 4096]) {
  test(`multi-write capture bounds retained capacity for ${length} bytes`, () => {
    const capture = new Capture();
    const producer = new Uint8Array(length - 1).fill(255);
    capture.writeRawSync(Uint8Array.of(0));
    capture.writeRawSync(producer);
    const chunk = capture.chunks[0]!;
    const extracted = capture.takeBytes();

    assert.ok(extracted.buffer.byteLength <= length * 2,
      `${extracted.buffer.byteLength} retained for ${length} output bytes`);
    if (length >= 2048) assert.equal(extracted, chunk);
    assert.deepEqual(extracted, Uint8Array.from([0, ...producer]));
    producer.fill(88);
    capture.writeRawSync(producer);
    capture.writeRawSync(Uint8Array.of(10));
    const next = capture.takeBytes();
    assert.equal(extracted[0], 0);
    assert.ok(extracted.subarray(1).every(byte => byte === 255));
    extracted.fill(65);
    assert.deepEqual(next, Uint8Array.from([...producer, 10]));
    assert.equal(capture.length, 0);
    assert.deepEqual(capture.chunks, []);
  });
}

test("shell retains compact independent text and binary output across executions", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  const retained: Uint8Array[] = [];
  for (let index = 0; index < 32; index++) {
    const result = await shell.exec("echo -n a; echo b; bytes >&2");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "ab\n");
    assert.equal(result.stderr, "\0\ufffdé\ufffd\n");
    retained.push(result.stdoutBytes, result.stderrBytes);
  }
  const buffers = new Set(retained.map(bytes => bytes.buffer));
  const capacity = [...buffers].reduce((total, buffer) => total + buffer.byteLength, 0);
  const length = retained.reduce((total, bytes) => total + bytes.byteLength, 0);
  assert.ok(capacity <= length * 2, `${capacity} retained for ${length} output bytes`);
  for (let index = 0; index < retained.length; index += 2) {
    assert.deepEqual(retained[index], Uint8Array.of(97, 98, 10));
    assert.deepEqual(retained[index + 1], Uint8Array.of(0, 255, 195, 169, 128, 10));
    retained[index]!.fill(88);
    retained[index + 1]!.fill(88);
  }
});
