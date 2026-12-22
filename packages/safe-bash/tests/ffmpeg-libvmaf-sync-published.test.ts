import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/libvmaf-xml.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 results: these same inputs at 4 and 3 fps.
const defaultScores = [97.428600, 4.515148, 30.137612, 30.956698, 100];
const nearestScores = [97.428600, 97.049174, 6.590274, 30.956698, 100];
for (const [mode, showTiming] of [["default", false], ["nearest", false], ["", true], ["nearest", true]] as const) {
  test(`bundled libvmaf synchronizes reference timestamps: ${mode || "omitted"}${showTiming ? " with timing" : ""}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "128x128",
        "-framerate", "4", "-i", "/in", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "128x128",
        "-framerate", "3", "-i", "/in2", "-filter_complex",
        "[0:v][1:v]libvmaf=n_threads=1:log_fmt=json:log_path=/stats" +
          (mode ? ":ts_sync_mode=" + mode : "") + (showTiming ? ",showinfo" : ""),
        "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, 5 * 128 * 128 * 3 / 2);
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "82b42a022bbe9fa68868e523fb7df80a2f8fe39ccbd64828216f0d87727d4bba");
    const report = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/stats"))) as {
      frames: { frameNum: number; metrics: { vmaf: number } }[];
    };
    assert.deepEqual(report.frames.map(frame => frame.frameNum), [0, 1, 2, 3, 4]);
    for (const [index, expected] of (mode === "nearest" ? nearestScores : defaultScores).entries()) {
      const actual = report.frames[index]!.metrics.vmaf;
      // libvmaf 3.0.0 differs from the recorded 2.3.0 by under 0.001 points.
      assert.ok(Math.abs(actual - expected) < 0.001, `frame ${index}: ${actual} != ${expected}`);
    }
    if (showTiming) {
      assert.deepEqual([...stderr.matchAll(/\bpts_time:(\S+)/g)].map(match => Number(match[1])),
        [0, 0.25, 0.5, 0.75, 1]);
    }
    for (const [name, bytes] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
    }
  });
}
