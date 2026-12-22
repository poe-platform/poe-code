import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: six 4x4 RGBA frames at 4 fps. Round the signed
// input offset once, away from zero at a half tick, before shifting frames.
const checksums = ["4b5e1220", "8dae1410", "cffe1600", "125d17f0", "54ad19e0", "96fd1bd0"];
for (const [offset, firstPts] of [["-0.125001", -1], ["-0.125000", -1], ["-0.124999", 0], ["0.125000", 1]] as const) {
  test(`bundled ffmpeg rounds input offset ${offset} on the rawvideo clock`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.concat(Array.from({ length: 6 }, (_, frame) =>
      Buffer.concat(Array(16).fill(Buffer.from([30 + frame * 30, 73 + frame * 10, 170 - frame * 10, 17 + frame])))));
    let stderr = "";
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", "4x4", "-framerate", "4", "-itsoffset", offset, "-i", "/in",
          "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "framecrc", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const expected = "#tb 0: 1/4\n#media_type 0: video\n#codec_id 0: rawvideo\n#dimensions 0: 4x4\n#sar 0: 0/1\n"
        + checksums.map((checksum, frame) => {
          const pts = String(firstPts + frame).padStart(10);
          return `0, ${pts}, ${pts},        1,       64, 0x${checksum}\n`;
        }).join("");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
