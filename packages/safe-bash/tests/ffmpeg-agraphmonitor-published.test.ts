import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: twelve RGB24 frames through EOF from 4096 stereo PCM sample pairs.
test("bundled agraphmonitor drains stereo audio to the native RGB24 graph frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from("0000001000200000000000f000e00000".repeat(1024), "hex");
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  let checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]agraphmonitor=size=192x128[v]", "-map", "[v]",
      "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 192 * 128 * 3 * 12);
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "8c7f0a9117102225158d44f91cc27bebae435d24d35f21dde0e2a4e6d4a5622a");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});
