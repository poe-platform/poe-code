import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-aresample-input-declarations.json" with { type: "json" };

// FFmpeg 7.0.2 recordings agree byte-for-byte across both runs and all eight
// declarations: negotiation retains the stereo 8 kHz source even for mono/16 kHz.
test("bundled aresample input layout and rate declarations preserve negotiated input", async t => {
  const input = Buffer.from(fixture.inputHex, "hex");
  const expected = Buffer.from(fixture.outputHex, "hex");
  let control: Buffer | undefined;
  for (const args of fixture.args) {
    await t.test(args[args.indexOf("-af") + 1]!, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, expected.length);
      for (let offset = 0; offset < output.length; offset += 8) {
        // Native SIMD and Wasm summation can differ in the final double bits.
        assert.ok(Math.abs(output.readDoubleLE(offset) - expected.readDoubleLE(offset)) <= 1e-15,
          `sample ${offset / 8} differs from the native recording`);
      }
      if (control) assert.deepEqual(output, control, "input declarations do not alter the signal");
      else control = output;
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled aresample input declarations stop active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = ["-stream_loop", "-1", ...fixture.args[1]!.slice(0, -1), "pipe:1"];
    const controller = new AbortController(), reason = new Error(`stop resampling: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}
