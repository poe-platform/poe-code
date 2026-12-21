import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled mptestsrc preserves native 512x512 RGB24 frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "mptestsrc=rate=4",
      "-frames:v", "4", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const bytes = await readFuseFile(fs, "/out");
  assert.equal(bytes.length, 512 * 512 * 4 * 3);
  // Recorded FFmpeg 7.0.2 output; detailed sample/resource coverage belongs to the runtime package.
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "77c60d6a6ab9d9dbfc344a2fc11540e3d132be1e74430d33204b7753a6c15c60");
});
