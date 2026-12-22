import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-aresample-force.json" with { type: "json" };

test("bundled FFmpeg forces equal-rate filtering with flags and swr_flags", async () => {
  const input = inflateSync(Buffer.from(reference.input, "base64"));
  const filtered = inflateSync(Buffer.from(reference.filtered, "base64"));
  const outputs: Buffer[] = [];
  for (const fixture of reference.cases) {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, peak = 0, checks = 0, stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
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
      assert.equal(output.length, 2048 * 2 * 8);
      if (fixture.forced) {
        assert.equal(output.length, filtered.length);
        let difference = 0;
        for (let offset = 0; offset < output.length; offset += 8) {
          const sample = output.readDoubleLE(offset);
          // Native SIMD and Wasm scalar double arithmetic differ by a few ulps.
          assert.ok(Math.abs(sample - filtered.readDoubleLE(offset)) <= 1e-15,
            `recorded sample ${offset / 8}`);
          difference = Math.max(difference, Math.abs(sample - input.readDoubleLE(offset)));
        }
        assert.ok(difference > 0.0007, "forced filtering must change equal-rate samples");
      } else {
        assert.deepEqual(output, input);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.ok(peak >= 512 * 1024 * 1024, "accounts for the runtime heap and filter state");
      assert.equal(reserved, 0, "releases runtime memory");
      outputs.push(output);
    } finally { await fs.destroy(); }
  }
  assert.deepEqual(outputs[0], outputs[2], "disabled flag aliases agree");
  assert.deepEqual(outputs[1], outputs[3], "forced flag aliases agree");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled forced resampling stops on ${stop} and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`stop forced resampling: ${stop}`);
    let reserved = 0, writes = 0;
    try {
      await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.input, "base64")));
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-stream_loop", "-1", ...reference.cases[1]!.args.slice(0, -1), "pipe:1"],
        fs, cwd: "/", env: {}, signal: controller.signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
          assert.ok(bytes.length > 0);
          assert.ok(reserved > 0, "accounts for memory while filtering");
          writes++;
          if (stop === "cancel") controller.abort(reason);
        } },
        stderr: { async write() {} },
        checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      })), error => error === reason);
      assert.equal(writes, 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
