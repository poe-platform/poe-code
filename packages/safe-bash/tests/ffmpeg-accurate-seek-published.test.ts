import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/ffmpeg-accurate-seek.mp4", import.meta.url));

test("bundled ffmpeg retains H.264 GOP preroll only when accurate seeking is disabled", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  // Native FFmpeg 7.0.2: sixteen lossless 16x16 YUV420P frames at 5 fps,
  // keyframes at 0 and 8. Accurate seeking discards the first three frames.
  for (const [flag, length, hash] of [
    ["-noaccurate_seek", 6144, "7ceabce583897364cb645a2dda25601bb622d9e4a39b3dd1034bacfd98abebc4"],
    ["-accurate_seek", 4992, "205854c21d42865ad27b696c1967e7b2504e87d82a8a73d82038f0c9d10ebd38"]
  ] as const) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-ss", "0.6", flag, "-i", "/in", "-fps_mode", "passthrough",
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  }
});
