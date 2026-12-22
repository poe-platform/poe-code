import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six gray main frames and their first two as reference.
// This texture reproduces the recorded inputs and output prefixes byte for byte.
for (const shortest of [0, 1]) {
  test(`bundled vif shortest=${shortest} takes precedence over eof_action=pass`, async t => {
    const input = Buffer.from(Array.from({ length: 64 * 64 * 6 }, (_, i) => {
      const x = i % 64, y = Math.floor(i / 64) % 64, frame = Math.floor(i / 4096);
      return 20 + (7 * x + 11 * y + x * y + 31 * frame) % 200;
    }));
    const reference = input.subarray(0, 64 * 64 * 2);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", reference);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", ...["/in", "/in2"].flatMap(path => [
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "64x64", "-framerate", "4", "-i", path
      ]), "-filter_complex", `[0:v][1:v]vif=shortest=${shortest}:eof_action=pass,metadata=mode=print[v]`,
      "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), shortest ? reference : input);
    const metadata = stderr.split("\n").filter(line => line.includes("[Parsed_metadata_")).map(line =>
      line.slice(line.indexOf("] ") + 2));
    assert.deepEqual(metadata, ["frame:0    pts:0       pts_time:0",
      ...[0, 1, 2, 3].map(scale => `lavfi.vif.scale.${scale}=1.000000`),
      "frame:1    pts:1       pts_time:0.25",
      ...[0, 1, 2, 3].map(scale => `lavfi.vif.scale.${scale}=1.000000`)]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(checks > 1);
    assert.ok(peak > 0 && peak <= 512 * 1024 * 1024 + 2 * 65536);
    assert.equal(reserved, 0);
  });
}
