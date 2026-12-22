import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-scroll-yuv444p.json" with { type: "json" };

// Two-frame YUV444P outputs recorded with FFmpeg 7.0.2, including every Y, U and V byte.
for (const fixture of fixtures) {
  test(`bundled scroll wraps full-resolution chroma at ${fixture.size}x${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    for (const { filter, output } of [{ filter: "null", output: fixture.input }, ...fixture.outputs]) {
      let stderr = "", reserved = 0, checks = 0, peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${fixture.size}x${fixture.size}`, "-framerate", "4", "-i", "/in", "-vf", filter,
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
      assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
      const actual = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = inflateSync(Buffer.from(output, "base64"));
      const planeBytes = fixture.size * fixture.size;
      assert.equal(actual.length, 2 * 3 * planeBytes);
      for (let plane = 0; plane < 6; plane++) {
        const start = plane * planeBytes, end = start + planeBytes;
        assert.equal(Buffer.compare(actual.subarray(start, end), expected.subarray(start, end)), 0,
          `${filter}: frame ${Math.floor(plane / 3)}, plane ${"YUV"[plane % 3]}`);
      }
      const changed = actual.reduce((count, value, index) => count + Number(value !== input[index]), 0);
      assert.equal(changed, filter === "null" ? 0 : planeBytes * (filter.includes("pos=") ? 6 : 3), filter);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
