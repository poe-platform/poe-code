import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-dblur-planes.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs for two textured YUV444P frames per size.
for (const fixture of fixtures) {
  test(`bundled dblur independently filters ${fixture.size} luma and chroma`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    const planeSize = input.length / 6;
    for (const { planes, expected } of fixture.outputs) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", `dblur=planes=${planes}`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, inflateSync(Buffer.from(expected, "base64")));
      assert.equal(output.length, input.length, "retains both frames");
      for (let plane = 0; plane < 6; plane++) {
        const start = plane * planeSize;
        const actual = output.subarray(start, start + planeSize);
        const original = input.subarray(start, start + planeSize);
        if (planes & (1 << (plane % 3))) assert.notDeepEqual(actual, original);
        else assert.deepEqual(actual, original);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak >= 512 * 1024 * 1024, "admits runtime memory including intermediate planes");
      assert.ok(checks > 1, "checks the processing budget");
      assert.equal(reserved, 0, "releases admitted memory");
    }
  });
}

// FFmpeg 7.0.2 preserves these constant fields and bypasses patterned planes.
for (const [width, height, count] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  for (const planes of [1, 0]) {
    test(`bundled dblur preserves ${width}x${height}/${count} frames with planes=${planes}`, async () => {
      const size = width * height;
      const input = Buffer.from(Array.from({ length: size * count }, (_, i) => planes
        ? [64, 96, 160, 192][Math.floor(i / size) % 4]!
        : (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / size)) % 256));
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        for (const filter of ["null", `dblur=angle=30:radius=2:planes=${planes}`]) {
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
              "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
          assert.equal(reserved, 0);
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}
