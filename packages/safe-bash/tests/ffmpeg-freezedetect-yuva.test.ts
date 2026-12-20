import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 reference: changing native chroma must not report a freeze,
// even though these saturated samples clip to identical RGB previews.
for (const changing of [true, false]) {
  test(`bundled freezedetect handles ${changing ? "changing" : "static"} YUVA444P planes`, async () => {
    const input = Buffer.concat(Array.from({ length: 6 }, (_, frame) => Buffer.concat([
      Buffer.alloc(128, 16), Buffer.alloc(128, 16 + (changing ? 16 * (frame % 4) : 0)),
      Buffer.alloc(128, 240), Buffer.alloc(128, 255)
    ])));
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", "32x4", "-framerate", "4", "-i", "/in", "-vf",
          "freezedetect=n=0.001:d=1,metadata=print", "-fps_mode", "passthrough",
          "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      const reports = stderr.split("\n").filter(line => line.includes("lavfi.freezedetect."))
        .map(line => line.slice(line.indexOf("lavfi.freezedetect.")));
      assert.deepEqual(reports, changing ? [] : [
        "lavfi.freezedetect.freeze_start: 0", "lavfi.freezedetect.freeze_start=0"
      ]);
      if (!changing) assert.ok(stderr.includes("pts_time:1\n"), stderr);
    } finally {
      await fs.destroy();
    }
  });
}
