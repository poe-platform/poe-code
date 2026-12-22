import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/scale-src-range.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 8.0.1, -cpuflags 0 -filter_threads 1, explicit in_range=tv/pc.
// Scalar rounding and the current chroma conversion differ from FFmpeg 7 SIMD.
for (const { name, inputRange, filterRange } of [
  { name: "unspecified" },
  { name: "input tv", inputRange: "tv" },
  { name: "input pc", inputRange: "pc" },
  { name: "filter tv overrides input pc", inputRange: "pc", filterRange: "tv" },
  { name: "filter pc overrides input tv", inputRange: "tv", filterRange: "pc" }
]) {
  for (const child of [0, 1]) {
    test(`scale src_range=${child} with range ${name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = `scale=12:12:src_range=${child}`
        + (inputRange ? ":out_range=tv" : "")
        + (filterRange ? `:in_range=${filterRange}` : "");
      if (inputRange) args.splice(args.indexOf("-i"), 0, "-color_range", inputRange);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const range = filterRange ?? inputRange;
      const expectedRange = range === undefined ? child : Number(range === "pc");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex[expectedRange]!, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024 && peak <= 514 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}

for (const stop of ["cancel", "budget"]) {
  test(`scale src_range releases memory after active ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = "scale=12:12:src_range=1";
    args.splice(args.indexOf("-i"), 0, "-stream_loop", "-1");
    args[args.length - 1] = "pipe:1";
    const controller = new AbortController();
    const reason = new Error(`stop scale: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
