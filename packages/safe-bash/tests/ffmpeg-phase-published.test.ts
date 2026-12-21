import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-phase.json" with { type: "json" };

// FFmpeg 7.0.2 recordings cover both field orders and all three YUV planes.
const cases = [
  ...recorded.gray.map(entry => ({ ...entry, format: "gray", input: Uint8Array.from(
    { length: entry.width * entry.height * entry.frames }, (_, offset) => {
      const x = offset % entry.width;
      const y = Math.floor(offset / entry.width) % entry.height;
      const frame = Math.floor(offset / (entry.width * entry.height));
      return y >= 4 && y < entry.height - 4 && x >= 4 + frame && x < entry.width - 4 ? 200 : 0;
    }) })),
  ...recorded.yuv444p.cases.map(entry => ({ ...entry, width: 8, height: 8, frames: 6,
    format: "yuv444p", input: Buffer.from(recorded.yuv444p.inputHex, "hex") }))
];

for (const { width, height, frames, format, mode, input, sha256 } of cases) {
  test(`bundled ffmpeg phase=${mode} preserves ${frames} ${width}x${height} ${format} frames`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", `phase=mode=${mode}`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
      const frameBytes = width * height * (format === "gray" ? 1 : 3);
      assert.deepEqual(output.subarray(0, frameBytes), new Uint8Array(input.subarray(0, frameBytes)));
      assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
