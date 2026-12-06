import assert from "node:assert/strict";
import test from "node:test";
import {base64Parts} from "./json-output.js";

test("qpdf cancels Base64 output even when its final chunk is small", async () => {
  const controller = new AbortController(), reason = {cancelled: true};
  async function* input() {
    yield Uint8Array.of(255);
    controller.abort(reason);
  }
  await assert.rejects(async () => {
    for await (const chunk of base64Parts(input(), controller.signal)) {
      assert.equal(controller.signal.aborted, false, `emitted ${chunk} after cancellation`);
    }
  }, error => error === reason);
});
