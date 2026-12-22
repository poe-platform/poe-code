import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/scale-dst-range.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 8.0.1 scalar output with explicit out_range=tv/pc. The original
// FFmpeg 7 SIMD fixtures use different rounding; range precedence is unchanged.
for (const range of [undefined, "tv", "pc"]) {
  for (const child of [0, 1]) {
    test(`scale dst_range=${child} with output range ${range ?? "unspecified"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
          "-framerate", "5", "-i", "/in", "-vf", `scale=12:12:dst_range=${child}${range ? `:out_range=${range}` : ""}`,
          "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const expectedRange = range === undefined ? child : Number(range === "pc");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex[expectedRange]!, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024 && peak <= 514 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}
