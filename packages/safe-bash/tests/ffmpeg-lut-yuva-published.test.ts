import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const component of ["a", "c3"]) {
  test(`bundled ffmpeg applies generic YUVA444P lut with ${component}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Uint8Array.from({ length: 768 }, (_, i) =>
        (37 * i + Math.floor(i / 9) + 47 * Math.floor(i / 192)) % 256));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "16x12",
          "-framerate", "4", "-i", "/in", "-vf", `lut=${component}=negval`, "-vsync", "0",
          "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      // Complete output recorded with @ffmpeg/core 0.12.10, including default YUV clipping.
      assert.equal(createHash("sha256").update(await readFuseFile(fs, "/out")).digest("hex"),
        "5fdf9a745ed8cdbb5b77c9c736dff2a74ce34121bc75f6b77375c050b99b3e1b");
    } finally { await fs.destroy(); }
  });
}
