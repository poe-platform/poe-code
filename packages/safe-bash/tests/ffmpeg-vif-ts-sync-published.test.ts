import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six main frames at 4 fps, four reference frames at
// 3 fps. The generated inputs and five-frame output match the recordings exactly.
for (const mode of [0, 1]) {
  test(`bundled vif selects ${mode ? "nearest" : "previous"} reference timestamps`, async t => {
    const input = Buffer.from(Array.from({ length: 6 * 64 * 64 }, (_, i) => {
      const x = i % 64, y = Math.floor(i / 64) % 64, frame = Math.floor(i / 4096);
      return 20 + (7 * x + 11 * y + x * y + 31 * frame) % 200;
    }));
    const reference = input.subarray(0, 4 * 64 * 64);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", reference);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info",
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "64x64", "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "64x64", "-framerate", "3", "-i", "/in2",
        "-filter_complex", `[0:v][1:v]vif=ts_sync_mode=${mode},metadata=mode=print[v]`, "-map", "[v]",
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input.subarray(0, 5 * 64 * 64));
    const metadata = stderr.split("\n").filter(line => line.includes("lavfi.vif.scale."))
      .map(line => line.slice(line.indexOf("lavfi.vif.scale.")));
    assert.deepEqual(metadata, [
      [1, 1, 1, 1],
      mode ? [1, 1, 1, 1] : [0.011134, 0.040810, 0.063280, 0.135945],
      [0.006869, 0.060549, 0.084217, 0.174867],
      [0.008619, 0.047420, 0.079894, 0.154179],
      [0.009510, 0.056506, 0.097478, 0.177164]
    ].flatMap(scales => scales.map((value, scale) => `lavfi.vif.scale.${scale}=${value.toFixed(6)}`)));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
