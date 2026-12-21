import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: two RGB24 frames from 2048 stereo PCM sample pairs.
test("bundled a3dscope maps stereo audio to the requested RGB24 frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from("0000001000200000000000f000e00000".repeat(512), "hex");
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  let checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]a3dscope=size=128x96[v]", "-map", "[v]", "-frames:v", "2",
      "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 128 * 96 * 3 * 2);
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "d2a95749aca8743ddac634483bbf8fe047e1bc3718e37bff602615e67bcc154d");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});
