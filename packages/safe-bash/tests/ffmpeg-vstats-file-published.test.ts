import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg writes video statistics without changing media output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Uint8Array.from({ length: 192 }, (_, index) => index % 96);
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg",
    args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-vstats_file", "/side", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.equal(reserved, 0);
  // Stable fields from FFmpeg 7.0.2-static; ignore host clocks and build identity.
  const rows = new TextDecoder().decode(await readFuseFile(fs, "/side")).trim().split("\n");
  assert.equal(rows.length, 2);
  for (const [index, row] of rows.entries()) {
    assert.ok(row.startsWith(`out=  0 st=  0 frame=     ${index} q= -0.0 f_size=     96 `), row);
  }
});
