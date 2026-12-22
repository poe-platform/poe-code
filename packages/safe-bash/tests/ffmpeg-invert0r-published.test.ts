import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg inverts RGB with frei0r while preserving alpha", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Four RGBA pixels from the FFmpeg 7.0.2 / frei0r 1.8.0 recording.
  await writeFuseFile(fs, "/in", Buffer.from("003b76b107427db80e4984bf15508bc6", "hex"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
      "-video_size", "2x2", "-i", "/in", "-vf", "frei0r=filter_name=invert0r",
      "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
    Buffer.from("ffc489b1f8bd82b8f1b67bbfeaaf74c6", "hex"));
});
