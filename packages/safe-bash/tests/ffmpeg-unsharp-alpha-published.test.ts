import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg sharpens the full YUVA420 alpha plane", async () => {
  const fs = createMemoryFuseFileSystem();
  // 16x16 luma/alpha and 8x8 chroma; alpha uses the independently calculated
  // binomial-blur reference from the command package tests.
  const input = Buffer.concat(([[16, 31], [8, 71], [8, 113], [16, 47]] as const).map(([width, seed]) =>
    Buffer.from(Array.from({ length: width * width }, (_, i) =>
      (i * 37 + Math.floor(i / width) * 19 + seed) % 256))));
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva420p", "-video_size", "16x16",
        "-framerate", "4", "-i", "/in", "-vf", "unsharp=alpha_msize_x=3:alpha_amount=1",
        "-frames:v", "1", "-pix_fmt", "yuva420p", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 640);
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "4a8492a9e1bc93c9bda401d637872f04534cf1df2088b4ff16fbc7db04eadda5");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await fs.destroy();
  }
});
