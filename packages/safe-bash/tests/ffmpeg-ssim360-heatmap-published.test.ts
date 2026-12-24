import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-ssim360-heatmap.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: a quoted video ID and one 4x2 heat-map frame row.
// Increasing the bottom row's weight changes SSIM360, but preserves the video.
for (const fixture of fixtures) {
  for (const { weight, stats } of fixture.cases) {
    test(`bundled ssim360 ${fixture.size} weights the bottom heat-map row by ${weight}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      const reference = inflateSync(Buffer.from(fixture.reference, "base64"));
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", reference);
      const options = ["-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixture.size, "-framerate", "4"];
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", ...options, "-i", "/in", ...options, "-i", "/in2",
          "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:ref_projection=e:main_projection=e:ref_stereo=mono:main_stereo=mono:default_heatmap_width=4:default_heatmap_height=2:heatmap_str='chart\n0,1,1,1,1,${weight},${weight},${weight},${weight}'[out]`,
          "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "framecrc", "/out"],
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
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.expectedFramecrc);
      const actual = new TextDecoder().decode(await readFuseFile(fs, "/stats")).trimEnd().split(" ");
      const expected = stats.trimEnd().split(" ");
      assert.equal(actual.length, expected.length);
      assert.equal(actual[0], expected[0]);
      for (let i = 1; i <= 3; i++) {
        const [plane, value] = actual[i]!.split(":");
        const [expectedPlane, expectedValue] = expected[i]!.split(":");
        assert.equal(plane, expectedPlane);
        // The same FFmpeg tape calculation with musl versus glibc asinf differs
        // by at most 0.000012 here; allow one printed decimal unit for rounding.
        assert.ok(Math.abs(Number(value) - Number(expectedValue)) <= 0.000013,
          `${plane}: ${value} differs from recorded ${expectedValue}`);
      }
      assert.deepEqual(actual.slice(4), expected.slice(4));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}

for (const stop of ["memory", "cancel", "budget"]) {
  test(`bundled ssim360 heat-map processing preserves ${stop} rejection`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixture.reference, "base64")));
    const options = ["-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixture.size, "-framerate", "4"];
    const controller = new AbortController();
    const reason = new Error(`ssim360 ${stop} refused`);
    let reserved = 0, frames = 0, writes = 0, stderr = "";
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", ...options, "-i", "/in", ...options, "-i", "/in2",
        "-filter_complex", "[0:v][1:v]ssim360=stats_file=stats:use_tape=1:ref_projection=e:main_projection=e:ref_stereo=mono:main_stereo=mono:default_heatmap_width=4:default_heatmap_height=2:heatmap_str='chart\n0,1,1,1,1,8,8,8,8',showinfo[out]",
        "-map", "[out]", "-f", "null", "-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() { writes++; } },
      stderr: { async write(bytes) {
        writes++;
        stderr += new TextDecoder().decode(bytes);
        if (frames === 0 && stderr.includes("Parsed_showinfo") && stderr.includes("pts_time:")) {
          assert.ok(reserved >= 512 * 1024 * 1024);
          frames++;
          if (stop === "cancel") controller.abort(reason);
        }
      } },
      checkBudget() { if (stop === "budget" && frames > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes >= 512 * 1024 * 1024);
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }), error => error === reason);
    assert.equal(reserved, 0);
    if (stop === "memory") {
      assert.equal(writes, 0);
      await assert.rejects(readFuseFile(fs, "/stats"), { code: "ENOENT" });
    } else assert.equal(frames, 1);
  });
}
