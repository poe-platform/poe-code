import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./ffmpeg-metadata-print-cases.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 metadata print results; every case retains all five frames.
for (const { filter, prints } of reference.cases) {
  it(`filters video metadata print records: ${filter}`, async () => {
    const input = Buffer.from(reference.inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "8x8", "-framerate", "5", "-i", "/in", "-vf", filter,
          "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), prints ? reference.tags : "");
    } finally {
      await fs.destroy();
    }
  });
}
