import assert from "node:assert/strict";
import test from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { quotePrintf } from "./printf-quote.js";

test("Wasm quoting preserves UTF-8 units and shell context across transfer boundaries", async () => {
  const signal = new AbortController().signal;
  for (let offset = 1020; offset < 1028; offset++) {
    const prefix = "a".repeat(offset);
    const bytes = Buffer.concat([Buffer.from(prefix + "🦊é"), Buffer.from([255])]);
    assert.equal(Buffer.from(await quotePrintf(bytes, true, signal)).toString(), `$'${prefix}🦊é\\377'`);
    assert.equal(Buffer.from(await quotePrintf(Buffer.from(prefix + ":~é"), true, signal)).toString(), prefix + ":\\~é");
  }
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("é"), false, signal)).toString(), "$'\\303\\251'");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("a'b"), true, signal, true)).toString(), "'a'\\''b'");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("'"), true, signal, true)).toString(), "\\'");
  assert.equal(Buffer.from(await quotePrintf(new Uint8Array(), true, signal)).toString(), "''");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("\u{1faea}"), true, signal)).toString(), "\u{1faea}");
});

test("Wasm quoting releases its request when cancelled during scanning or rendering", async () => {
  for (const stop of [2, 9]) {
    const controller = new AbortController();
    const reason = new Error("cancel quoting");
    let calls = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++calls === stop) controller.abort(reason); });
    await assert.rejects(quotePrintf(Buffer.from("a".repeat(8192)), true, controller.signal), error => error === reason);
    assert.equal(calls, stop);
    assert.equal(Buffer.from(await quotePrintf(Buffer.from("ok"), true, new AbortController().signal)).toString(), "ok");
  }
});
