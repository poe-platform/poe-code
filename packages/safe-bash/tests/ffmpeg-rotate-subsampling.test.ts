import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, hsub, vsub] of [
  ["yuv444p", 1, 1],
  ["yuv422p", 2, 1],
  ["yuv420p", 2, 2]
] as const) {
  test(`bundled rotate resolves horizontal and vertical subsampling for ${format}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const frameBytes = 16 * 12 + 2 * (16 / hsub) * (12 / vsub);
    const input = Buffer.from(Array.from({ length: frameBytes * 3 }, (_, i) => (17 * i + 11) % 256));
    await writeFuseFile(fs, "/in", input);
    const outputs = new Map<string, Buffer>();
    for (const expression of ["1", "2", "hsub", "vsub"]) {
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "16x12", "-framerate", "4", "-i", "/in",
          "-vf", `rotate=angle=${expression}*0.2:bilinear=0`,
          "-pix_fmt", format, "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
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
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(peak > 0, "command reserves its memory budget");
      assert.equal(reserved, 0, "command releases its memory reservation");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      outputs.set(expression, output);
      if (format === "yuv444p" && expression !== "2") {
        // Independent FFmpeg WASM recording: three 16x12 frames at 4 fps,
        // byte i = (17*i+11)%256, rotate=angle=hsub*0.2:bilinear=0 (also vsub).
        assert.equal(createHash("sha256").update(output).digest("hex"),
          "dabbbf013d9ca0ec980e4e46cb4b0c3248f6709e160199d0a3cae45ba5a8f3c7");
      }
    }
    // Upstream rotate negotiates unequal-subsampling YUV422P to YUV444P.
    // Expressions describe that filter input, rather than the raw input layout.
    assert.deepEqual(outputs.get("hsub"), outputs.get(String(format === "yuv422p" ? 1 : hsub)));
    assert.deepEqual(outputs.get("vsub"), outputs.get(String(vsub)));
    assert.notDeepEqual(outputs.get("1"), outputs.get("2"), "numeric angles produce distinct frames");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
