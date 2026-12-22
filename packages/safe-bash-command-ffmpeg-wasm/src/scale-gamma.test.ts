import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/scale-gamma.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 RGB24 output, with one filter thread. This is the
// ordinary scale filter's gamma option, independent of zscale's agamma.
for (const { name, filter, expectedHex } of fixture.cases) {
  for (const threads of [0, 1, 2]) {
    test(`bundled scale matches native RGB24 pixels with ${name}, ${threads} threads`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex.repeat(2), "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = filter;
      args.unshift("-filter_threads", String(threads));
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
      const actual = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(expectedHex.repeat(2), "hex");
      assert.equal(actual.length, expected.length);
      assert.equal(actual.findIndex((value, index) => value !== expected[index]), -1, "first differing pixel byte");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024, "accounts for the bounded runtime heap");
      assert.equal(reserved, 0);
    });
  }
}

for (const stop of ["cancel", "budget"]) {
  test(`gamma scaling stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = "scale=12:12:gamma=1";
    args[args.length - 1] = "pipe:1";
    const controller = new AbortController();
    const reason = new Error(`stop gamma scaling: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args], fs, cwd: "/", env: {},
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
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
