import assert from "node:assert/strict";
import test from "node:test";
import {encodeBase64Chunks} from "./index.js";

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
