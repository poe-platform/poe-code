import assert from "node:assert/strict";
import test from "node:test";
import {encodeBase64Chunks, RustByteCodec} from "./index.js";

for (const length of [0, 1, 2, 3, 65537]) {
  test(`streaming Base64 preserves ${length} bytes across input boundaries`, async () => {
    const input = Uint8Array.from({length}, (_, index) => index % 256);
    async function* chunks() {
      yield input.subarray(0, 1);
      yield new Uint8Array();
      yield input.subarray(1, 3);
      yield input.subarray(3);
    }
    const output = [];
    for await (const chunk of encodeBase64Chunks(chunks(), new AbortController().signal)) {
      assert.ok(chunk.length > 0 && chunk.length <= 4096);
      output.push(chunk);
    }
    assert.equal(output.join(""), Buffer.from(input).toString("base64"));
  });
}

test("streaming Base64 respects backpressure and closes abandoned input", async () => {
  let read = 0, closed = false;
  async function* input() {
    try {
      read++;
      yield new Uint8Array(16384);
      read++;
      yield Uint8Array.of(255);
    } finally { closed = true; }
  }
  for await (const chunk of encodeBase64Chunks(input(), new AbortController().signal)) {
    assert.equal(chunk.length, 4096);
    assert.equal(read, 1);
    break;
  }
  assert.equal(closed, true);
});

test("streaming Base64 preserves cancellation and input failure reasons", async () => {
  const controller = new AbortController(), reason = {cancelled: true};
  controller.abort(reason);
  async function* input() { yield Uint8Array.of(255); }
  await assert.rejects(async () => {
    for await (const chunk of encodeBase64Chunks(input(), controller.signal)) assert.fail(chunk);
  }, error => error === reason);
  async function* failed() { yield Uint8Array.of(1); throw reason; }
  let prefix = "";
  await assert.rejects(async () => {
    for await (const chunk of encodeBase64Chunks(failed(), new AbortController().signal)) prefix += chunk;
  }, error => error === reason);
  assert.ok("AQ==".startsWith(prefix));
  assert.ok(!prefix.endsWith("="));
});

for (const length of [3, 6, 57, 3072, 3075, 4096]) {
  for (const fails of [false, true]) {
    test(`streaming Base64 cancels after output from ${length} bytes before ${fails ? "failing" : "successful"} input resumes`, async t => {
      const close = t.mock.method(RustByteCodec.prototype, "close");
      const controller = new AbortController(), reason = new Error("cancelled");
      let reads = 0, closed = 0;
      async function* input() {
        try {
          reads++;
          yield new Uint8Array(length);
          reads++;
          if (fails) throw new Error("second pull");
          yield Uint8Array.of(255);
        } finally { closed++; }
      }
      const output = encodeBase64Chunks(input(), controller.signal);
      assert.deepEqual(await output.next(), {value: "A".repeat(Math.min(length / 3 * 4, 4096)), done: false});
      controller.abort(reason);
      await assert.rejects(output.next(), error => error === reason);
      assert.equal(reads, 1);
      assert.equal(closed, 1);
      assert.equal(close.mock.callCount(), 1);
    });
  }
}

test("streaming Base64 preserves a source failure after an output boundary", async t => {
  const close = t.mock.method(RustByteCodec.prototype, "close");
  const reason = new Error("second pull");
  let closed = 0;
  async function* input() {
    try {
      yield Uint8Array.of(0, 0, 0);
      throw reason;
    } finally { closed++; }
  }
  const output = encodeBase64Chunks(input(), new AbortController().signal);
  assert.deepEqual(await output.next(), {value: "AAAA", done: false});
  await assert.rejects(output.next(), error => error === reason);
  assert.equal(closed, 1);
  assert.equal(close.mock.callCount(), 1);
});

test("streaming Base64 releases the codec and source on return at an output boundary", async t => {
  const close = t.mock.method(RustByteCodec.prototype, "close");
  let closed = 0;
  async function* input() {
    try {
      yield Uint8Array.of(0, 0, 0);
      assert.fail("input resumed after return");
    } finally { closed++; }
  }
  const output = encodeBase64Chunks(input(), new AbortController().signal);
  assert.deepEqual(await output.next(), {value: "AAAA", done: false});
  assert.deepEqual(await output.return(undefined), {value: undefined, done: true});
  assert.equal(closed, 1);
  assert.equal(close.mock.callCount(), 1);
});
