import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six main frames and two identical reference frames at
// 4 fps. Each native output is an unchanged prefix of the recorded main input.
for (const [option, frames] of [
  ["eof_action=repeat", 2], ["eof_action=pass", 6], ["repeatlast=1", 2], ["repeatlast=0", 6]
] as const) {
  test(`bundled vif honors ${option} at reference EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(Array.from({ length: 6 * 64 * 64 }, (_, index) => {
      const x = index % 64, y = Math.floor(index / 64) % 64, frame = Math.floor(index / 4096);
      return 20 + (x * (7 + y) + y * 11 + frame * 31) % 200;
    }));
    const reference = input.subarray(0, 2 * 64 * 64);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", reference);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", ...["/in", "/in2"].flatMap(path =>
        ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "64x64", "-framerate", "4", "-i", path]),
      "-filter_complex", `[0:v][1:v]vif=${option},metadata=mode=print[v]`, "-map", "[v]",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input.subarray(0, frames * 64 * 64));
    const metadata = stderr.split("\n").filter(line => line.includes("lavfi.vif.scale."))
      .map(line => line.slice(line.indexOf("lavfi.vif.scale.")));
    assert.deepEqual(metadata, Array.from({ length: 8 }, (_, i) => `lavfi.vif.scale.${i % 4}=1.000000`));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.ok(peak < 513 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
