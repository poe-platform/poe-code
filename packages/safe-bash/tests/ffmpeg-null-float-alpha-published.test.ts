import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-premultiply-float.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 null and copy outputs equal this two-frame GBRAP input.
// Check the fourth plane separately: these tiny alpha samples disappear in RGBA8.
const input = Buffer.from(fixture.inputHex, "hex");

for (const mode of ["null", "copy"] as const) {
  test(`bundled ffmpeg retains the float alpha plane through ${mode}`, async t => {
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
        "-framerate", "10", "-i", "/in", ...(mode === "copy" ? ["-c:v", "copy"] : ["-vf", "null"]),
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 512);
    assert.deepEqual([192, 196, 200, 204].map(offset => output.readFloatLE(offset)),
      [0, 2 ** -24, 2 ** -20, 2 ** -16]);
    for (let frame = 0; frame < 2; frame++) {
      const start = frame * 256 + 192;
      assert.deepEqual(output.subarray(start, start + 64), input.subarray(start, start + 64),
        `frame ${frame} alpha plane`);
    }
    assert.deepEqual(output, input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= input.length + output.length);
    assert.equal(reserved, 0);
  });
}
