import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg includes SoXR with precision and Chebyshev controls", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.alloc(256 * 16));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", "aresample=16000:resampler=soxr:precision=28:cheby=1", "-f", "s16le", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.alloc(512 * 4));
});
