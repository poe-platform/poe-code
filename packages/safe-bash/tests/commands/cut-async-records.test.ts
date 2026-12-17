import assert from "node:assert/strict";
import { test } from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { FsError } from "../../src/contracts/index.js";
import { chunks, fixture, run } from "./helpers.js";

for (const ending of ["\n", ""]) {
  test(`cut copies fragmented records in linear space (${JSON.stringify(ending)})`, async t => {
    const bytes = new TextEncoder().encode("first," + "value,".repeat(20_000) + ending);
    const fs = await fixture();
    const set = Uint8Array.prototype.set;
    let copied = 0;
    t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
      copied += source.length;
      return set.call(this, source, offset);
    });
    const result = await run("cut", ["-d,", "-f1"], { fs, commands: textCommands(), stdin: chunks(bytes, 1024) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "first\n");
    assert.ok(copied <= bytes.length * 3, `${copied} copied bytes for ${bytes.length} input bytes`);
  });
}

for (const width of [1, 7, 4096]) {
  test(`cut preserves binary fields, empty records and final fragments in ${width}-byte chunks`, async () => {
    const bytes = new Uint8Array([0xff, 44, 0xfe, 10, 10, 97, 44, 44, 98, 10, 0, 128, 10, 122, 44, 113]);
    const commands = textCommands();
    for (const [field, expected] of [
      [1, [0xff, 10, 10, 97, 10, 0, 128, 10, 122, 10]],
      [2, [0xfe, 10, 10, 10, 0, 128, 10, 113, 10]],
      [4, [10, 10, 10, 0, 128, 10, 10]],
    ] as const) {
      const result = await run("cut", ["-d,", `-f${field}`], { commands, stdin: chunks(bytes, width) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, Buffer.from(expected));
    }
  });
}

test("cut owns incomplete chunks when the producer reuses its buffer", async () => {
  const bytes = new TextEncoder().encode("first,");
  const stdin = { async *[Symbol.asyncIterator]() {
    yield bytes;
    bytes.fill(120);
    yield bytes;
    bytes.fill(0);
    yield new Uint8Array();
    yield new TextEncoder().encode("\nnext,end\ntail");
  } };
  const result = await run("cut", ["-d,", "-f1"], { commands: textCommands(), stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "first\nnext\ntail\n");
});

for (const failure of ["read", "abort"] as const) {
  test(`cut discards incomplete records and closes input after ${failure}`, async () => {
    const controller = new AbortController();
    const reason = new Error("stop incomplete cut record");
    let closed = false;
    const commands = textCommands();
    const stdin = { async *[Symbol.asyncIterator]() {
      try {
        yield new TextEncoder().encode("first,ok\npartial,");
        yield new TextEncoder().encode("more,");
        if (failure === "abort") controller.abort(reason);
        else throw new FsError("EIO");
        yield new TextEncoder().encode("last");
      } finally { closed = true; }
    } };
    const result = run("cut", ["-d,", "-f1"], { commands, stdin, signal: controller.signal });
    if (failure === "abort") await assert.rejects(result, error => error === reason);
    else {
      const output = await result;
      assert.equal(output.exitCode, 1);
      assert.equal(output.stdout, "first\n");
      assert.match(output.stderr, /EIO/);
    }
    assert.equal(closed, true);
    const next = await run("cut", ["-d,", "-f1"], { commands, stdin: chunks("fresh,value", 2) });
    assert.equal(next.exitCode, 0, next.stderr);
    assert.equal(next.stdout, "fresh\n");
  });
}
