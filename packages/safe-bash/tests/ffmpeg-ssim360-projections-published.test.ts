import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-ssim360-projections.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: equirectangular control and either input changed to cubemap.
for (const fixture of fixtures) {
  for (const { main, reference, stats } of fixture.cases) {
    test(`bundled ssim360 ${fixture.size} selects main=${main} and reference=${reference} independently`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      const second = inflateSync(Buffer.from(fixture.reference, "base64"));
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", second);
      const options = ["-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixture.size, "-framerate", "4"];
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", ...options, "-i", "/in", ...options, "-i", "/in2",
          "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:ref_projection=${reference}:main_projection=${main}:ref_stereo=mono:main_stereo=mono[out]`,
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
        // The same FFmpeg tape code with musl versus glibc asinf differs by at
        // most 0.000010 here; allow one more printed decimal unit for rounding.
        assert.ok(Math.abs(Number(value) - Number(expectedValue)) <= 0.000011,
          `${plane}: ${value} differs from recorded ${expectedValue}`);
      }
      assert.deepEqual(actual.slice(4), expected.slice(4));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
}
