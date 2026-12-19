import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete RGBA output recordings from FFmpeg 5.1.4 WASM. At width 200,
// the column count gains a digit and the top axis margin grows from 10 to 20.
for (const [size, axis, hash, maxFileBytes] of [
  ["192x128", "", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  ["192x128", ":axis=0", "a910ab72a4a28745eaa2878c7db067298d743be5d7d5321018af055b5967dafe"],
  ["192x128", ":axis=1", "06e97be0a43674aed81def6ee819e268793137e98c81848ac2b8e34293c1671b"],
  ["200x128", ":axis=1", "e45a02f10e86132ad0aa3d36a07a0099bd4f75d747638cc13af2a1904cacf413"],
  ["192x128", ":axis=1", undefined, 1024]
] as const) {
  it(`bundled datascope ${size}${axis} preserves axes, readouts and file limits (${maxFileBytes ?? "default"})`, async () => {
    const input = Buffer.from(Array.from({ length: 8 * 6 * 4 }, (_, i) =>
      (29 * i + 17 * Math.floor(i / 5)) % 256));
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand(maxFileBytes ? { limits: { maxFileBytes } } : {}).execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf", `datascope=size=${size}${axis}`,
          "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxFileBytes) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes("file write limit exceeded"), stderr);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = await readFuseFile(fs, "/out");
        const [width, height] = size.split("x").map(Number);
        assert.equal(output.length, width! * height! * 4);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
