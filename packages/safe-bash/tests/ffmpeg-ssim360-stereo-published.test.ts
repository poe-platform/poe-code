import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-ssim360-stereo.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 YUV444P inputs and reports. Each input changes stereo
// layout independently; the shared mono/mono control is run once per size.
for (const fixture of fixtures) {
  for (const { main, ref, stats } of fixture.cases) {
    test(`bundled ssim360 ${fixture.size} measures main=${main}, ref=${ref} independently`, async t => {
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
          "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:ref_projection=e:main_projection=e:ref_stereo=${ref}:main_stereo=${main}[out]`,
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
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), fixture.framecrc);
      const actual = Buffer.from(await readFuseFile(fs, "/stats")).toString().trimEnd().split(" ");
      const expected = stats.trimEnd().split(" ");
      assert.equal(actual.length, expected.length);
      for (let i = 0; i < expected.length; i++) {
        if (i >= 1 && i <= 3) {
          const [channel, value] = actual[i]!.split(":");
          const [expectedChannel, expectedValue] = expected[i]!.split(":");
          assert.equal(channel, expectedChannel);
          // Float spherical coordinates differ across native and Wasm libm.
          // Bound channel drift to 0.00003; frame count, All and dB stay exact.
          assert.ok(Math.abs(Number(value) - Number(expectedValue)) <= 0.00003,
            `${channel}: ${value} != ${expectedValue}`);
        } else {
          assert.equal(actual[i], expected[i]);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
      assert.ok(peak >= 512 * 1024 * 1024, "admits the runtime including tape scratch and report buffers");
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.equal(reserved, 0, "releases admitted memory");
    });
  }
}
