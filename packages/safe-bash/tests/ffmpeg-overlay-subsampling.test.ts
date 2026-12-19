import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, hsub, vsub] of [
  ["rgb", 1, 1],
  ["yuv444", 1, 1],
  ["yuv422", 2, 1],
  ["yuv420", 2, 2]
] as const) {
  test(`bundled overlay exposes ${format} output subsampling in both coordinates`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(Array.from({ length: 16 * 12 * 3 * 3 }, (_, i) => (17 * i + 11) % 256));
    const overlay = Buffer.from(Array.from({ length: 4 * 4 * 3 * 3 }, (_, i) => (5 * i + 1) % 256));
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/small", overlay);
    const outputs = new Map<string, Buffer>();
    for (const position of new Set([
      `x=${hsub}:y=${vsub}`, "x=hsub:y=vsub", "x=vsub:y=hsub",
      `x=${vsub}:y=${hsub}`, "x=0:y=0",
      ...(format === "rgb" ? ["x=hsub:y=2", "x=vsub:y=2"] : [])
    ])) {
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y",
          "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x12", "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "4", "-i", "/small",
          "-filter_complex", `[0:v][1:v]overlay=${position}:format=${format}[out]`,
          "-map", "[out]", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: {
          reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          }
        }
      });
      assert.equal(result.exitCode, 0, `${position}: ${stderr}`);
      assert.equal(stderr, "");
      assert.ok(peak > 0, "command reserves its memory budget");
      assert.equal(reserved, 0, "command releases its memory reservation");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, main.length);
      outputs.set(position, output);
      if (format === "rgb" && position.endsWith("y=2")) {
        // Recorded FFmpeg WASM output for these three RGB24 input frames.
        assert.equal(createHash("sha256").update(output).digest("hex"),
          "1ae196b06e20df3320b0f67db82bf3c7a2717f845232a4a3395e2bf8bc68f753");
        const expected = Buffer.from(main);
        for (let frame = 0; frame < 3; frame++) {
          for (let row = 0; row < 4; row++) {
            const start = (frame * 4 * 4 + row * 4) * 3;
            expected.set(overlay.subarray(start, start + 4 * 3), (frame * 16 * 12 + (row + 2) * 16 + 1) * 3);
          }
        }
        assert.deepEqual(output, expected);
      }
    }
    assert.deepEqual(outputs.get("x=hsub:y=vsub"), outputs.get(`x=${hsub}:y=${vsub}`));
    assert.deepEqual(outputs.get("x=vsub:y=hsub"), outputs.get(`x=${vsub}:y=${hsub}`));
    assert.notDeepEqual(outputs.get("x=hsub:y=vsub"), outputs.get("x=0:y=0"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/small")), overlay);
  });
}
