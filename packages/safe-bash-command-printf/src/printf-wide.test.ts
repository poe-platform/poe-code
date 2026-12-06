import assert from "node:assert/strict";
import test from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { widePrintf } from "./printf-wide.js";

test("Wasm wide selection counts GNU multibyte units across bounded transfers", async () => {
  const signal = new AbortController().signal;
  for (let offset = 1020; offset < 1028; offset++) {
    const bytes = Buffer.concat([Buffer.alloc(offset, 97), Buffer.from([252, 132, 128, 128, 128, 128, 122])]);
    const result = await widePrintf(bytes, false, offset + 1, signal);
    assert.equal(result.characters, offset + 1);
    assert.deepEqual(result.bytes, bytes.subarray(0, offset + 6));
    const broken = Buffer.concat([bytes, Buffer.from([255])]);
    const fallback = await widePrintf(broken, false, offset + 1, signal);
    assert.equal(fallback.characters, offset + 1);
    assert.equal(fallback.bytes.length, 0);
  }
});

test("wide characters ignore an invalid tail and empty characters respect zero precision", async () => {
  const signal = new AbortController().signal;
  const bytes = Buffer.from([195, 169, 255]);
  assert.deepEqual(await widePrintf(bytes, true, undefined, signal), {bytes: bytes.subarray(0, 2), characters: 1});
  assert.deepEqual(await widePrintf(bytes, false, 1, signal), {bytes: bytes.subarray(0, 0), characters: 1});
  assert.deepEqual(await widePrintf(new Uint8Array(), true, undefined, signal), {bytes: Uint8Array.of(0), characters: 1});
  assert.deepEqual(await widePrintf(new Uint8Array(), true, 0, signal), {bytes: new Uint8Array(), characters: 0});
});

test("wide scanning remains cancellable after precision is filled and releases its request", async () => {
  const controller = new AbortController();
  const reason = new Error("stop validation");
  let calls = 0;
  registerYieldCheckpoint(controller.signal, () => { if (++calls === 3) controller.abort(reason); });
  await assert.rejects(widePrintf(Buffer.alloc(8192, 97), false, 1, controller.signal), error => error === reason);
  assert.equal(calls, 3);
  const result = await widePrintf(Buffer.from("ok"), false, undefined, new AbortController().signal);
  assert.deepEqual(result, {bytes: Buffer.from("ok"), characters: 2});
});
