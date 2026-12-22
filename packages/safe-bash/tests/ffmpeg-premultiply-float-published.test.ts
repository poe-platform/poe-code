import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-premultiply-float.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: two 4x4 float32 frames in planar G, B, R, A order.
// Alpha includes zero, 2^-24, and one; an 8-bit intermediate loses these samples.
const input = Buffer.from(fixture.inputHex, "hex");
const premultiplied = Buffer.from(fixture.premultipliedHex, "hex");

for (const planes of [0, 1, 2, 4, 7, 15, "copy"] as const) {
  test(`bundled premultiply preserves float GBRAP samples with planes=${planes}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let checks = 0;
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrapf32le", "-video_size", "4x4",
        "-framerate", "10", "-i", "/in",
        ...(planes === "copy" ? ["-c:v", "copy"] : ["-vf", `premultiply=inplace=1:planes=${planes}`]),
        "-pix_fmt", "gbrapf32le", "-f", "rawvideo", "/out"],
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
    const expected = Buffer.from(input);
    for (let frame = 0; frame < 2; frame++) {
      for (let plane = 0; plane < 3; plane++) {
        if (planes !== "copy" && planes & (1 << plane)) {
          const start = frame * 256 + plane * 64;
          premultiplied.copy(expected, start, start, start + 64);
        }
      }
    }
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, expected);
    if (planes === 15) {
      assert.equal(output.readFloatLE(0), 0);
      assert.equal(output.readFloatLE(4), 2.97691258310806e-8);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= input.length + output.length);
    assert.equal(reserved, 0);
  });
}
