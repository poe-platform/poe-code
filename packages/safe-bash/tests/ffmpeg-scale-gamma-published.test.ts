import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-scale-gamma.json" with { type: "json" };

// FFmpeg 7.0.2 RGB24 recording. The package owns the gamma/thread matrix;
// this checks that Safe Bash's published command pin includes the correction.
test("bundled FFmpeg applies scale gamma correction with default threading", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), fixture.expectedHex);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
