import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { lineBatches, Limits, type Line, type ReadState } from "./shared.js";
import type { SearchOptions } from "./options.js";

async function read(source: ByteSource, options: SearchOptions = {}, signal = new AbortController().signal, binary: "skip" | "binary" | "text" = "text", nullData = false) {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "rg", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const state: ReadState = { bytesRead: 0, bytesSearched: 0, binaryOffset: null, skipped: false };
  const lines: Line[] = [];
  try {
    for await (const batch of lineBatches(source, new Limits(context, options), state, binary, nullData, () => 128, true, true)) {
      lines.push(...batch);
    }
    return { lines, state };
  } finally { await fs.destroy(); }
}

async function* chunks(input: Uint8Array, size = 65536) {
  for (let offset = 0; offset < input.length; offset += size) yield input.subarray(offset, offset + size);
}

for (const size of [65536, 131072, 1048576, 4194304, 8388608]) {
  for (const terminated of [true, false]) {
    test(`long ${size}-byte record (${terminated ? "LF" : "EOF"}) copies a linear number of bytes`, async t => {
      const input = new Uint8Array(size).fill(120);
      if (terminated) input[size - 1] = 10;
      let copied = 0;
      const set = Uint8Array.prototype.set;
      t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
        copied += source.length;
        return set.call(this, source, offset);
      });
      const { lines, state } = await read(chunks(input));
      assert.equal(lines.length, 1);
      assert.deepEqual(lines[0]!.rawBytes, input);
      assert.deepEqual(lines[0]!.content, input.subarray(0, terminated ? size - 1 : size));
      assert.equal(lines[0]!.terminated, terminated);
      assert.deepEqual(state, { bytesRead: size, bytesSearched: size, binaryOffset: null, skipped: false });
      assert.ok(copied <= size * 5, `copied ${copied} bytes for ${size} input bytes`);
    });
  }
}

test("partial buffers expose only used bytes and retain independent record ownership", async () => {
  const input = new TextEncoder().encode("abcdef\r\nxy\r\nlast\r");
  const first = await read(chunks(input, 3));
  const before = first.lines.map(line => line.rawBytes.slice());
  const second = await read(chunks(new TextEncoder().encode("123456\r\nzz\r\nnext\r"), 3));
  assert.deepEqual(first.lines.map(line => new TextDecoder().decode(line.bytes)), ["abcdef", "xy", "last"]);
  assert.deepEqual(first.lines.map(line => [line.number, line.offset, line.rawLength, line.terminated]), [
    [1, 0, 8, true], [2, 8, 4, true], [3, 12, 5, false],
  ]);
  assert.deepEqual(first.lines.map(line => line.rawBytes), before);
  for (const line of first.lines) for (const other of second.lines) assert.notEqual(line.rawBytes.buffer, other.rawBytes.buffer);
});

for (const terminated of [true, false]) {
  test(`long record limits remain exact at ${terminated ? "LF" : "EOF"}`, async () => {
    const input = new Uint8Array(100003).fill(120);
    if (terminated) input[input.length - 1] = 10;
    const maxLineBytes = input.length - Number(terminated);
    const result = await read(chunks(input, 10000), { maxLineBytes, maxFileBytes: input.length });
    assert.deepEqual(result.lines[0]!.rawBytes, input);
    await assert.rejects(read(chunks(input, 10000), { maxLineBytes: maxLineBytes - 1 }), { message: "line byte limit exceeded" });
    await assert.rejects(read(chunks(input, 10000), { maxFileBytes: input.length - 1 }), { message: "input file byte limit exceeded" });
  });
}

test("cancellation closes the source while accumulating a long record", async () => {
  const controller = new AbortController();
  const reason = new Error("stop long record");
  let closed = false;
  const source = (async function* () {
    try {
      yield new Uint8Array(65536).fill(120);
      controller.abort(reason);
      yield new Uint8Array(65536).fill(120);
      assert.fail("must stop reading after cancellation");
    } finally { closed = true; }
  })();
  await assert.rejects(read(source, {}, controller.signal), error => error === reason);
  assert.equal(closed, true);
});

for (const binary of ["text", "binary", "skip"] as const) {
  for (const nullData of [false, true]) {
    test(`chunk boundaries preserve CRLF and NUL records (${binary}, nullData=${nullData})`, async () => {
      const input = new TextEncoder().encode("abc\r\ndef\0ghi\r\njkl\r");
      const expected = await read(chunks(input, input.length), {}, undefined, binary, nullData);
      for (const size of [1, 2, 3, 5, 7]) {
        const actual = await read(chunks(input, size), {}, undefined, binary, nullData);
        if (binary === "skip" && !nullData) {
          assert.equal(actual.state.skipped, true);
          assert.equal(actual.state.binaryOffset, 8);
        } else {
          const records = (lines: Line[]) => lines.map(line => [
            line.bytes, line.content, line.rawBytes, line.rawLength, line.number, line.offset, line.terminated, line.all,
          ]);
          assert.deepEqual(actual.state, expected.state);
          assert.deepEqual(records(actual.lines), records(expected.lines));
        }
      }
    });
  }
}

for (const bound of ["maxLineBytes", "maxFileBytes"] as const) {
  test(`pending capacity never grows past ${bound}`, async t => {
    const size = 100003;
    const input = new Uint8Array(size).fill(120);
    const set = Uint8Array.prototype.set;
    t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
      assert.ok(this.length <= size, `allocated ${this.length} bytes with a ${size}-byte limit`);
      return set.call(this, source, offset);
    });
    const { lines } = await read(chunks(input, 10000), { [bound]: size });
    assert.deepEqual(lines[0]!.rawBytes, input);
  });
}

test("pending bytes own their input when the producer reuses its chunk", async () => {
  const buffer = new Uint8Array(3);
  const source = (async function* () {
    buffer.fill(97);
    yield buffer;
    buffer.fill(98);
    yield buffer;
    buffer.fill(99);
    yield buffer;
  })();
  const { lines } = await read(source);
  assert.equal(new TextDecoder().decode(lines[0]!.content), "aaabbbccc");
});
