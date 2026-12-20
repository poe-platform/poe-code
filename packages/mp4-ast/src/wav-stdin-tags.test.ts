import assert from "node:assert/strict";
import { it } from "node:test";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";

// Four PCM samples followed by INFO/title; native FFprobe omits it on a pipe.
const bytes = Buffer.from("524946464600000057415645666d74201000000001000100401f0000803e00000200100064617461080000006400c8002c0190014c49535412000000494e464f494e414d0600000068656c6c6f00", "hex");

for (const seekable of [false, true]) {
  it(`discovers trailing WAV tags only when seekable=${seekable}`, async () => {
    const options = { seekable };
    const results = [
      wavAst().probe(bytes, options),
      await probeWavSource({ size: bytes.length, async read(offset, length) {
        if (!seekable) assert.ok(offset < 60, "must not read trailing INFO payload");
        return bytes.subarray(offset, offset + length);
      } }, options),
      await probeWavStream((async function* () {
        for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
      })(), options)
    ];
    for (const result of results) assert.deepEqual(result.format.tags ?? {}, seekable ? { title: "hello" } : {});
  });
}
