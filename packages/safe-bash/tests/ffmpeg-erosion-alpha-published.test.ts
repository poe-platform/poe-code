import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete output hashes recorded from independent @ffmpeg/core 0.12.10.
for (const [filter, hash] of [
  ["erosion", "95fb85fa087c6f8fbe376ac26ed644896e12ea6ad175e8d70b00118cbe66aee2"],
  ["erosion=threshold3=0", "8ba2d85e5f047f465d968e827ba004314ceab54269be74c708b25eb6844bae8e"]
] as const) {
  test(`bundled ffmpeg preserves native YUVA444P bytes with ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(Array.from({ length: 384 }, (_, i) => (31 * i + Math.floor(i / 7) + 73 * Math.floor(i / 96)) % 256));
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "12x8",
          "-framerate", "4", "-i", "/in", "-vf", filter, "-vsync", "0", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 384);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      if (filter === "erosion=threshold3=0") assert.deepEqual(output.subarray(288), input.subarray(288));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
