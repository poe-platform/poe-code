import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, statFusePath } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-ssim360-shortest.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four main frames and two reference frames always
// produce two output frames and measurements, even when framesync says repeat.
for (const fixture of fixtures) {
  for (const override of ["", "eof_action=endall", "eof_action=repeat", "repeatlast=0", "repeatlast=1",
    "shortest=1", "shortest=0", "eof_action=repeat:repeatlast=1:shortest=0"]) {
    test(`bundled ssim360 ${fixture.size} stops at the shorter input with ${override || "defaults"}`, async t => {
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
          "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1${override ? `:${override}` : ""}[out]`,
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
      if (fixture.stats === null) assert.equal(await statFusePath(fs, "/stats"), null);
      else {
        const actual = new TextDecoder().decode(await readFuseFile(fs, "/stats")).trimEnd().split("\n");
        const expected = fixture.stats.trimEnd().split("\n");
        assert.equal(actual.length, 2);
        assert.equal(actual.length, expected.length);
        for (let frame = 0; frame < expected.length; frame++) {
          const fields = actual[frame]!.split(" ");
          const expectedFields = expected[frame]!.split(" ");
          assert.equal(fields.length, expectedFields.length);
          assert.equal(fields[0], expectedFields[0]);
          for (let plane = 1; plane <= 3; plane++) {
            const [name, value] = fields[plane]!.split(":");
            const [expectedName, expectedValue] = expectedFields[plane]!.split(":");
            assert.equal(name, expectedName);
            // Match the existing projection tests' tolerance for musl/glibc
            // tape-map math. Frame counts, aggregate scores and dB stay exact.
            assert.ok(Math.abs(Number(value) - Number(expectedValue)) <= 0.000011,
              `${name}: ${value} differs from recorded ${expectedValue}`);
          }
          assert.deepEqual(fields.slice(4), expectedFields.slice(4));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
}
