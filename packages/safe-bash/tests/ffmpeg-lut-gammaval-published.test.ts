import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded with @ffmpeg/core 0.12.10: one 16x12 gray frame, lut=c0=gammaval(0.5).
const input = Buffer.from(Array.from({ length: 192 }, (_, i) => (37 * i + Math.floor(i / 9)) % 256));
const expected = Buffer.from(
  "006189a8c2d9ed1b648dabc4dbf02a698fadc7ddf2346e93b0c9dff43d7396b3cbe1f5437799b6cee4f74a7a9cb8d0e6f9517e9fbad2e8fb5782a2bdd5eafd5d86a5c0d7ec006189a8c2d9ee1f668dabc4dcf02d6b90aec7ddf2376f94b1c9e0f43d7397b3cce2f6457799b6cee4f84c7b9db8d0e6fa527fa0bbd3e8fb5783a3bed5eafd5d86a5c0d8ec0f628aa8c2d9ee23678dabc5dcf02d6c91aec8def2376f94b1cae0f43f7497b3cce2f647789ab6cee4f84e7c9eb9d1e6fa527fa1bcd3",
  "hex"
);

for (const frames of [1, 3]) {
  it(`bundled lut evaluates grayscale gammaval for ${frames} frame(s)`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = Buffer.concat(Array.from({ length: frames }, () => input));
    try {
      await writeFuseFile(fs, "/in", source);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x12",
          "-framerate", "4", "-i", "/in", "-vf", "lut=c0=gammaval(0.5)", "-vsync", "0",
          "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
        Buffer.concat(Array.from({ length: frames }, () => expected)));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
    } finally { await fs.destroy(); }
  });
}
